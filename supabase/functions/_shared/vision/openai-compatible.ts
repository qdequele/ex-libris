import { VisionOutputSchema, type VisionOutput } from '@exlibris/shared';
import { VISION_SYSTEM_PROMPT, visionUserPrompt } from './prompt.ts';
import {
  VisionError,
  type VisionImageInput,
  type VisionProvider,
  type VisionResult,
  type VisionUsage,
} from './types.ts';

/**
 * Vision through an OpenAI-compatible Chat Completions endpoint (the Meilisearch AI Gateway,
 * `https://ai-gateway.meilisearch.com/v1`, or any compatible provider).
 *
 * The image goes inline as a base64 `data:` URL rather than a signed Storage URL: the gateway
 * cannot reach a local stack (signed URLs point at 127.0.0.1), every OpenAI-compatible provider
 * accepts data URLs, and there is no expiry race on retries. Images are ≤ 1568 px (tiles), i.e.
 * a few hundred KB.
 *
 * No `response_format`: JSON mode is not supported the same way by every model behind a
 * gateway. The prompt asks for JSON only and the answer is parsed leniently (code fences and
 * text around the object are tolerated), then validated by `VisionOutputSchema`.
 *
 * On a failure (network, timeout, HTTP error, invalid JSON) the primary model is retried once,
 * then the fallback model is tried once.
 */
export interface OpenAiCompatibleOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Tried after the primary failed twice; skipped when empty or equal to `model`. */
  fallbackModel?: string | null;
  fetch: typeof fetch;
  /** Per call. Default 60 s. */
  timeoutMs?: number;
  /** `max_completion_tokens`. Default 4096 (a dense shelf tile is ~40 books of ~60 tokens). */
  maxOutputTokens?: number;
  /** Image detail hint. Default `high`: spines are small text. */
  detail?: 'auto' | 'low' | 'high';
  /** Pause before the retry. Default 500 ms. */
  retryDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * A whole shelf photo lists every book in one answer (60 books and more, ~90 tokens each): the
 * tile limit would cut it short, and the call takes longer.
 */
export const WHOLE_PHOTO_MAX_OUTPUT_TOKENS = 16384;
export const WHOLE_PHOTO_TIMEOUT_MS = 180_000;

export const DEFAULT_VISION_MODEL = 'anthropic/claude-sonnet-5-5';
export const DEFAULT_VISION_FALLBACK_MODEL = 'openai/gpt-5.5';
export const DEFAULT_VISION_BASE_URL = 'https://ai-gateway.meilisearch.com/v1';

/** Base64 of bytes, without the call-stack limits of `String.fromCharCode(...bytes)`. */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * The JSON object in a model answer: plain JSON, JSON in a ```json fence, or JSON with text
 * around it. Throws when none parses.
 */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const candidates: string[] = [trimmed];
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fence?.[1]) candidates.push(fence[1].trim());
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(trimmed.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // next candidate
    }
  }
  throw new Error('answer is not JSON');
}

/** Validates a model answer; a bare array of books is accepted as `{ books }`. */
export function parseVisionAnswer(text: string): VisionOutput {
  const value = extractJson(text);
  const parsed = VisionOutputSchema.safeParse(Array.isArray(value) ? { books: value } : value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `answer does not match the schema (${issue?.path.join('.') ?? ''}: ${issue?.message ?? ''})`,
    );
  }
  return parsed.data;
}

interface ChatCompletion {
  choices?: { message?: { content?: string | { type?: string; text?: string }[] | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

class CallError extends Error {
  /** Worth retrying with the same model (timeouts, 429, 5xx, invalid answers). */
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.retryable = retryable;
  }
}

export class OpenAiCompatibleVision implements VisionProvider {
  readonly name = 'openai-compatible' as const;
  readonly #options: Required<Omit<OpenAiCompatibleOptions, 'fallbackModel'>> & {
    fallbackModel: string | null;
  };

  constructor(options: OpenAiCompatibleOptions) {
    this.#options = {
      timeoutMs: 60_000,
      maxOutputTokens: 4096,
      detail: 'high',
      retryDelayMs: 500,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      ...options,
      baseUrl: options.baseUrl.replace(/\/+$/, ''),
      fallbackModel: options.fallbackModel?.trim() || null,
    };
  }

  async analyze(image: VisionImageInput): Promise<VisionResult> {
    const { model, fallbackModel } = this.#options;
    const plan = [model, model];
    if (fallbackModel && fallbackModel !== model) plan.push(fallbackModel);

    const usage: VisionUsage = { inputTokens: 0, outputTokens: 0 };
    const modelsTried: string[] = [];
    const started = Date.now();
    let calls = 0;
    let lastError = 'no attempt';
    let lastErrorNotRetryable = false;
    for (let attempt = 0; attempt < plan.length; attempt++) {
      const current = plan[attempt]!;
      // A non-retryable error on the primary skips its retry.
      if (attempt === 1 && lastErrorNotRetryable) continue;
      if (attempt > 0) await this.#options.sleep(this.#options.retryDelayMs);
      if (!modelsTried.includes(current)) modelsTried.push(current);
      calls++;
      try {
        const { output, callUsage } = await this.#call(current, image);
        usage.inputTokens += callUsage.inputTokens;
        usage.outputTokens += callUsage.outputTokens;
        return {
          output,
          model: current,
          modelsTried,
          fallbackUsed: current !== model,
          calls,
          usage,
          latencyMs: Date.now() - started,
        };
      } catch (error) {
        if (error instanceof UsageCarrier) {
          usage.inputTokens += error.usage.inputTokens;
          usage.outputTokens += error.usage.outputTokens;
        }
        const callError = error instanceof CallError ? error : new CallError(String(error), true);
        lastError = `${current}: ${callError.message}`;
        lastErrorNotRetryable = !callError.retryable;
        console.warn(`[vision] ${image.label ?? 'image'} ${lastError}`);
      }
    }
    throw new VisionError(`Vision failed (${lastError})`, { modelsTried, calls, usage });
  }

  async #call(
    model: string,
    image: VisionImageInput,
  ): Promise<{ output: VisionOutput; callUsage: VisionUsage }> {
    const { baseUrl, apiKey, maxOutputTokens, detail } = this.#options;
    const timeoutMs = image.wholePhoto
      ? Math.max(this.#options.timeoutMs, WHOLE_PHOTO_TIMEOUT_MS)
      : this.#options.timeoutMs;
    let response: Response;
    try {
      response = await this.#options.fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          max_completion_tokens: image.wholePhoto
            ? Math.max(maxOutputTokens, WHOLE_PHOTO_MAX_OUTPUT_TOKENS)
            : maxOutputTokens,
          messages: [
            { role: 'system', content: VISION_SYSTEM_PROMPT },
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: visionUserPrompt(image.kind, {
                    wholePhoto: image.wholePhoto,
                    ocr: image.ocr,
                  }),
                },
                {
                  type: 'image_url',
                  image_url: {
                    url: `data:${image.mimeType};base64,${toBase64(image.bytes)}`,
                    detail,
                  },
                },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new CallError(timedOut ? `timed out after ${timeoutMs} ms` : 'network error', true);
    }
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const retryable = response.status === 429 || response.status >= 500;
      // The body may echo the request: log only its start, never the image.
      console.warn(`[vision] ${model} HTTP ${response.status}: ${body.slice(0, 300)}`);
      throw new CallError(`HTTP ${response.status}`, retryable);
    }
    const completion = (await response.json().catch(() => null)) as ChatCompletion | null;
    const callUsage: VisionUsage = {
      inputTokens: completion?.usage?.prompt_tokens ?? 0,
      outputTokens: completion?.usage?.completion_tokens ?? 0,
    };
    const content = completion?.choices?.[0]?.message?.content;
    const text =
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.map((part) => part.text ?? '').join('')
          : '';
    try {
      return { output: parseVisionAnswer(text), callUsage };
    } catch (error) {
      throw new UsageCarrier(
        error instanceof Error ? error.message : 'invalid answer',
        true,
        callUsage,
      );
    }
  }
}

/** An invalid answer still consumed tokens: they are counted. */
class UsageCarrier extends CallError {
  readonly usage: VisionUsage;
  constructor(message: string, retryable: boolean, usage: VisionUsage) {
    super(message, retryable);
    this.usage = usage;
  }
}
