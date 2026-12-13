import {
  RESOLVE_INSTRUCTIONS,
  applyResolveChoice,
  buildQueryPrompt,
  buildResolvePrompt,
  nearbyText,
  parseQueryAnswer,
  parseResolveAnswer,
  resolveCandidates,
  type Bbox,
  type CatalogueHit,
  type MatchResult,
  type OcrLine,
  type ResolveItem,
} from '@exlibris/shared';
import { DEFAULT_VISION_BASE_URL } from '../vision/openai-compatible.ts';
import type { CatalogueSearch } from './pipeline.ts';

/**
 * The model in the loop, after the matching: the books it left ambiguous or not found go to a
 * text model, which may ask for other searches (an original title, a corrected spelling), then
 * picks the work among the hits, or none (`applyResolveChoice`). Measured on a whole home library
 * (docs/SCAN-CALIBRATION.md): with Opus 5.5, books added without a question go from 73 % to 83 %.
 * Shared by `scan-shelf` and the evaluation harness (which caches the answers).
 */

/** Opus 5.5 found the most books in the evaluation; Sonnet 5.5 two points less. */
export const DEFAULT_RESOLVE_MODEL = 'anthropic/claude-opus-5-5';
/** A text-only answer takes seconds; past this the call is given up (the matching stays). */
export const RESOLVE_TIMEOUT_MS = 60_000;

export interface ChatPrompt {
  system: string;
  user: string;
}

/** One answer of the model; `stage` names the call (for caches and logs). */
export type ResolveChat = (prompt: ChatPrompt, stage: 'queries' | 'choose') => Promise<string>;

export interface ResolveUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

export interface ResolveBook {
  title: string | null;
  author: string | null;
  bbox: Bbox | null;
}

export interface ResolveResult {
  matches: MatchResult[];
  /** Hits per book, the model's own searches added. */
  hits: CatalogueHit[][];
  /** Per book asked (index), the model's answer. */
  choices: Map<number, { workId: string | null; sure: boolean }>;
  asked: number;
}

/**
 * Asks the model about the readable books the matching did not settle. Books it does not answer
 * keep their match. Throws when a call fails: the caller keeps the matching as it was.
 */
export async function resolveMatches(input: {
  books: readonly ResolveBook[];
  hits: readonly CatalogueHit[][];
  matches: readonly MatchResult[];
  /** Text the phone read on the photo, for the text near each spine. */
  lines: readonly OcrLine[];
  catalogue: CatalogueSearch;
  chat: ResolveChat;
  /** Let the model ask for other searches first (default: yes). */
  queries?: boolean;
  instructions?: string;
}): Promise<ResolveResult> {
  const hits = input.hits.map((list) => [...list]);
  const matches = [...input.matches];
  const choices: ResolveResult['choices'] = new Map();
  const open = input.books.flatMap((book, index) =>
    book.title && matches[index]!.status !== 'matched' ? [index] : [],
  );
  if (open.length === 0) return { matches, hits, choices, asked: 0 };

  const item = (index: number, ref: number): ResolveItem => {
    const book = input.books[index]!;
    return {
      ref,
      title: book.title,
      author: book.author,
      nearby: nearbyText(input.lines, book.bbox),
      candidates: resolveCandidates(book, hits[index]!),
    };
  };

  if (input.queries ?? true) {
    const items = open.map((index, i) => {
      const book = input.books[index]!;
      const title = book.title ?? '';
      return {
        ...item(index, i + 1),
        tried: book.author ? [`${title} ${book.author}`, title] : [title],
      };
    });
    const answer = await input.chat(buildQueryPrompt(items), 'queries');
    const asked = [
      ...parseQueryAnswer(
        answer,
        items.map((entry) => entry.ref),
      ).entries(),
    ];
    if (asked.length > 0) {
      const found = await input.catalogue.search(asked.flatMap(([, queries]) => queries));
      let offset = 0;
      for (const [ref, queries] of asked) {
        const index = open[ref - 1]!;
        hits[index]!.push(...found.slice(offset, offset + queries.length).flat());
        offset += queries.length;
      }
    }
  }

  const items = open.map((index, i) => item(index, i + 1));
  const answer = await input.chat(
    buildResolvePrompt(items, input.instructions ?? RESOLVE_INSTRUCTIONS),
    'choose',
  );
  for (const choice of parseResolveAnswer(answer, items)) {
    const index = open[choice.ref - 1]!;
    const pick = { workId: choice.workId, sure: choice.sure };
    choices.set(index, pick);
    matches[index] = applyResolveChoice(input.books[index]!, matches[index]!, hits[index]!, pick);
  }
  return { matches, hits, choices, asked: open.length };
}

/**
 * The model through an OpenAI-compatible chat API (the AI Gateway, `VISION_API_KEY`). Two tries,
 * `RESOLVE_TIMEOUT_MS` each. `usage` adds up the calls.
 */
export function gatewayChat(options: {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetch: typeof fetch;
  timeoutMs?: number;
  usage: ResolveUsage;
}): ResolveChat {
  const baseUrl = (options.baseUrl ?? DEFAULT_VISION_BASE_URL).replace(/\/+$/, '');
  return async (prompt) => {
    let lastError = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      let response: Response;
      try {
        response = await options.fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          signal: AbortSignal.timeout(options.timeoutMs ?? RESOLVE_TIMEOUT_MS),
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: options.model,
            max_completion_tokens: 4096,
            messages: [
              { role: 'system', content: prompt.system },
              { role: 'user', content: prompt.user },
            ],
          }),
        });
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        continue;
      }
      if (!response.ok) {
        lastError = `HTTP ${response.status}`;
        await response.body?.cancel();
        if (response.status < 500 && response.status !== 429) break;
        continue;
      }
      const body = (await response.json()) as {
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      options.usage.calls++;
      options.usage.inputTokens += body.usage?.prompt_tokens ?? 0;
      options.usage.outputTokens += body.usage?.completion_tokens ?? 0;
      return body.choices?.[0]?.message?.content ?? '';
    }
    throw new Error(`Model in the loop (${options.model}): ${lastError}`);
  };
}

/**
 * The model in the loop configured by the environment, or null when it is off: `RESOLVE_MODEL`
 * (default `DEFAULT_RESOLVE_MODEL`, `off` to turn it off), the vision key and base URL. Off with
 * the fixture vision provider (local development and tests).
 */
export function resolveModelFromEnv(
  getEnv: (name: string) => string | undefined,
): { model: string; apiKey: string; baseUrl?: string } | null {
  if ((getEnv('VISION_PROVIDER') ?? '').trim() === 'fixture') return null;
  const model = getEnv('RESOLVE_MODEL')?.trim() || DEFAULT_RESOLVE_MODEL;
  const apiKey = getEnv('VISION_API_KEY')?.trim();
  if (model === 'off' || !apiKey) return null;
  const baseUrl = getEnv('VISION_BASE_URL')?.trim();
  return { model, apiKey, ...(baseUrl ? { baseUrl } : {}) };
}
