import {
  DEFAULT_MATCH_THRESHOLDS,
  RESOLVE_INSTRUCTIONS,
  buildQueryPrompt,
  buildResolvePrompt,
  classifyMatch,
  nearbyText,
  parseQueryAnswer,
  parseResolveAnswer,
  resolveCandidates,
  type MatchThresholds,
  type OcrLine,
  type ResolveItem,
} from '@exlibris/shared';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_VISION_BASE_URL } from '../../../supabase/functions/_shared/vision/openai-compatible.ts';
import type { PreparedPhoto, RunContext } from './run.ts';
import { modelSlug } from './vision-cache.ts';

/**
 * The model in the loop (`--resolve <model>`): for the books the matching leaves ambiguous or not
 * found, the model may ask for other searches, then picks the work among the hits, or none. Its
 * answers are saved under `<cache>/resolve/<model>/`, keyed by the prompt: a replay with the same
 * prompt pays nothing, a new prompt asks again.
 */

export interface ResolveOptions {
  model: string;
  /** Instructions for the choice; the default ones otherwise. */
  instructions?: string;
  /** Let the model ask for other searches first. */
  queries: boolean;
  cacheDir: string;
  thresholds?: Readonly<MatchThresholds>;
  /** Text the phone read on the photo, for the nearby text. */
  lines: readonly OcrLine[];
}

export interface ResolveStats {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  asked: number;
  picked: number;
  sure: number;
}

/** A text-only answer takes seconds; past this the call is dropped and tried again. */
const CHAT_TIMEOUT_MS = 120_000;

/** Per detection: the model's pick (`sure`: matched without asking). */
export type Resolutions = Map<number, { workId: string | null; sure: boolean }>;

async function chat(
  context: RunContext,
  model: string,
  prompt: { system: string; user: string },
  cacheDir: string,
  stage: string,
  stats: ResolveStats,
): Promise<string> {
  const hash = createHash('sha256')
    .update(`${model}\n${prompt.system}\n${prompt.user}`)
    .digest('hex');
  const path = join(cacheDir, 'resolve', modelSlug(model), `${stage}-${hash.slice(0, 24)}.json`);
  try {
    return (JSON.parse(await readFile(path, 'utf8')) as { text: string }).text;
  } catch {
    // Not asked yet.
  }
  if (!context.gatewayKey) throw new Error('--resolve needs GATEWAY_API_KEY (root .env.local)');
  let lastError = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    let response: Response;
    try {
      response = await fetch(`${DEFAULT_VISION_BASE_URL}/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
        headers: {
          Authorization: `Bearer ${context.gatewayKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          max_completion_tokens: 4096,
          messages: [
            { role: 'system', content: prompt.system },
            { role: 'user', content: prompt.user },
          ],
        }),
      });
    } catch (error) {
      // Timed out or the connection dropped: try again.
      lastError = error instanceof Error ? error.message : String(error);
      continue;
    }
    if (!response.ok) {
      lastError = `HTTP ${response.status} ${(await response.text()).slice(0, 200)}`;
      if (response.status < 500 && response.status !== 429) break;
      await new Promise((done) => setTimeout(done, 2000 * (attempt + 1)));
      continue;
    }
    const body = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = body.choices?.[0]?.message?.content ?? '';
    stats.calls++;
    stats.inputTokens += body.usage?.prompt_tokens ?? 0;
    stats.outputTokens += body.usage?.completion_tokens ?? 0;
    await mkdir(join(cacheDir, 'resolve', modelSlug(model)), { recursive: true });
    await writeFile(path, JSON.stringify({ model, stage, text, usage: body.usage }, null, 2));
    return text;
  }
  throw new Error(`Resolve (${model}): ${lastError}`);
}

/** Asks the model about every unsettled book of a photo; adds the hits of its searches. */
export async function resolvePhoto(
  context: RunContext,
  photo: PreparedPhoto,
  options: ResolveOptions,
  stats: ResolveStats,
): Promise<Resolutions> {
  const thresholds = options.thresholds ?? DEFAULT_MATCH_THRESHOLDS;
  const open: number[] = [];
  photo.detections.forEach((detection, index) => {
    if (!detection.title) return;
    const match = classifyMatch(detection, photo.hits[index]!, thresholds);
    if (match.status !== 'matched') open.push(index);
  });
  const resolutions: Resolutions = new Map();
  if (open.length === 0) return resolutions;
  stats.asked += open.length;

  const item = (index: number, ref: number): ResolveItem => {
    const detection = photo.detections[index]!;
    return {
      ref,
      title: detection.title,
      author: detection.author,
      nearby: nearbyText(options.lines, detection.bbox),
      candidates: resolveCandidates(detection, photo.hits[index]!),
    };
  };

  if (options.queries) {
    const items = open.map((index, i) => ({
      ...item(index, i + 1),
      tried: queriesTried(photo, index),
    }));
    const answer = await chat(
      context,
      options.model,
      buildQueryPrompt(items),
      options.cacheDir,
      `queries-${photo.name}`,
      stats,
    );
    const extra = parseQueryAnswer(
      answer,
      items.map((entry) => entry.ref),
    );
    const asked = [...extra.entries()];
    if (asked.length > 0) {
      const hits = await context.catalogue.search(asked.flatMap(([, queries]) => queries));
      let offset = 0;
      for (const [ref, queries] of asked) {
        const index = open[ref - 1]!;
        photo.hits[index] = [
          ...photo.hits[index]!,
          ...hits.slice(offset, offset + queries.length).flat(),
        ];
        offset += queries.length;
      }
    }
  }

  const items = open.map((index, i) => item(index, i + 1));
  const answer = await chat(
    context,
    options.model,
    buildResolvePrompt(items, options.instructions ?? RESOLVE_INSTRUCTIONS),
    options.cacheDir,
    `choose-${photo.name}`,
    stats,
  );
  for (const choice of parseResolveAnswer(answer, items)) {
    const index = open[choice.ref - 1]!;
    resolutions.set(index, { workId: choice.workId, sure: choice.sure });
    if (choice.workId) stats.picked++;
    if (choice.sure) stats.sure++;
  }
  return resolutions;
}

function queriesTried(photo: PreparedPhoto, index: number): string[] {
  const detection = photo.detections[index]!;
  const title = detection.title ?? '';
  return detection.author ? [`${title} ${detection.author}`, title] : [title];
}
