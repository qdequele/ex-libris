import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MeiliClient } from '../../../supabase/functions/_shared/meili.ts';
import {
  detectBooks,
  matchBooks,
  meiliCatalogue,
} from '../../../supabase/functions/_shared/scan/pipeline.ts';
import { createVisionProvider } from '../../../supabase/functions/_shared/vision/index.ts';
import type { VisionProvider } from '../../../supabase/functions/_shared/vision/types.ts';
import type { AnnotatedPhoto } from './annotations.ts';
import { photoImages } from './images.ts';
import { scorePhoto, type PhotoMetrics, type PredictedBook } from './metrics.ts';

const FUNCTIONS_ENV = fileURLToPath(new URL('../../../supabase/functions/.env', import.meta.url));

/**
 * Environment of the run: the process environment first, then supabase/functions/.env (local
 * Meilisearch keys). Vision variables are the ones of the Edge Functions (VISION_*).
 */
export function loadEnv(): (name: string) => string | undefined {
  const file: Record<string, string> = {};
  try {
    for (const line of readFileSync(FUNCTIONS_ENV, 'utf8').split('\n')) {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (match?.[1]) file[match[1]] = match[2] ?? '';
    }
  } catch {
    // No functions/.env: everything must come from the environment.
  }
  return (name) => process.env[name] ?? file[name];
}

export interface PhotoRun {
  name: string;
  tiles: number;
  model: string | null;
  fallbackUsed: boolean;
  visionCalls: number;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  metrics: PhotoMetrics;
  error: string | null;
}

export interface RunContext {
  vision: VisionProvider;
  meili: MeiliClient;
}

export function createContext(
  env: (name: string) => string | undefined,
  providerOverride?: string,
): RunContext {
  // The evaluation is about the real model: functions/.env's VISION_PROVIDER=fixture (local
  // development) does not apply; only --provider or an exported VISION_PROVIDER does.
  const provider = providerOverride ?? process.env.VISION_PROVIDER ?? 'openai-compatible';
  const getEnv = (name: string) => (name === 'VISION_PROVIDER' ? provider : env(name));
  if (
    (getEnv('VISION_PROVIDER') ?? 'openai-compatible') !== 'fixture' &&
    !getEnv('VISION_API_KEY')
  ) {
    throw new Error(
      'VISION_API_KEY is not set: export it (AI Gateway key), or pass --provider fixture for a dry run',
    );
  }
  const meiliKey = env('MEILI_TENANT_PARENT_KEY');
  if (!meiliKey)
    throw new Error(
      'MEILI_TENANT_PARENT_KEY is not set (supabase/functions/.env or the environment)',
    );
  return {
    vision: createVisionProvider(getEnv, fetch),
    // Meilisearch as seen from this machine, not from the edge runtime.
    meili: new MeiliClient({
      url: env('MEILI_PUBLIC_URL') ?? 'http://localhost:7711',
      apiKey: meiliKey,
      fetch,
    }),
  };
}

/** Runs the shared pipeline (tiling, vision, merge, matching) on one annotated photo. */
export async function runPhoto(context: RunContext, photo: AnnotatedPhoto): Promise<PhotoRun> {
  const started = Date.now();
  const { images } = await photoImages(photo.imagePath);
  try {
    const { detections, stats } = await detectBooks(context.vision, images, 'shelf');
    const matches = await matchBooks(detections, meiliCatalogue(context.meili));
    const predicted: PredictedBook[] = detections.map((detection, index) => ({
      rawTitle: detection.title,
      rawAuthor: detection.author,
      status: matches[index]!.status,
      unreadable: !detection.title,
      candidates: matches[index]!.candidates,
    }));
    return {
      name: photo.name,
      tiles: images.length,
      model: stats.model,
      fallbackUsed: stats.fallbackUsed,
      visionCalls: stats.visionCalls,
      inputTokens: stats.usage.inputTokens,
      outputTokens: stats.usage.outputTokens,
      latencyMs: Date.now() - started,
      metrics: scorePhoto(photo.annotation.books, predicted),
      error: null,
    };
  } catch (error) {
    const stats = (
      error as {
        stats?: { visionCalls: number; usage: { inputTokens: number; outputTokens: number } };
      }
    ).stats;
    return {
      name: photo.name,
      tiles: images.length,
      model: null,
      fallbackUsed: false,
      visionCalls: stats?.visionCalls ?? 0,
      inputTokens: stats?.usage.inputTokens ?? 0,
      outputTokens: stats?.usage.outputTokens ?? 0,
      latencyMs: Date.now() - started,
      metrics: scorePhoto(photo.annotation.books, []),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
