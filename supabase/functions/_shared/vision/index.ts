import { HttpError } from '../errors.ts';
import { FixtureVision } from './fixture.ts';
import {
  DEFAULT_VISION_BASE_URL,
  DEFAULT_VISION_FALLBACK_MODEL,
  DEFAULT_VISION_MODEL,
  OpenAiCompatibleVision,
} from './openai-compatible.ts';
import type { VisionProvider } from './types.ts';

export * from './types.ts';
export { FixtureVision } from './fixture.ts';
export { OpenAiCompatibleVision } from './openai-compatible.ts';

/**
 * The vision provider configured by the environment:
 * - `VISION_PROVIDER=fixture`: canned results, no key (local development and tests);
 * - otherwise (`openai-compatible`, the default): `VISION_API_KEY` (required), `VISION_BASE_URL`,
 *   `VISION_MODEL`, `VISION_FALLBACK_MODEL`, `VISION_TIMEOUT_MS`.
 */
export function createVisionProvider(
  getEnv: (name: string) => string | undefined,
  fetchFn: typeof fetch,
): VisionProvider {
  const provider = (getEnv('VISION_PROVIDER') ?? 'openai-compatible').trim();
  if (provider === 'fixture') return new FixtureVision();
  if (provider !== 'openai-compatible') {
    throw new HttpError(500, 'misconfigured', `Unknown VISION_PROVIDER "${provider}"`);
  }
  const apiKey = getEnv('VISION_API_KEY')?.trim();
  if (!apiKey) {
    throw new HttpError(
      500,
      'misconfigured',
      'Missing VISION_API_KEY (or set VISION_PROVIDER=fixture)',
    );
  }
  const timeout = Number(getEnv('VISION_TIMEOUT_MS'));
  return new OpenAiCompatibleVision({
    baseUrl: getEnv('VISION_BASE_URL')?.trim() || DEFAULT_VISION_BASE_URL,
    apiKey,
    model: getEnv('VISION_MODEL')?.trim() || DEFAULT_VISION_MODEL,
    fallbackModel: getEnv('VISION_FALLBACK_MODEL')?.trim() || DEFAULT_VISION_FALLBACK_MODEL,
    fetch: fetchFn,
    ...(Number.isFinite(timeout) && timeout > 0 ? { timeoutMs: timeout } : {}),
  });
}
