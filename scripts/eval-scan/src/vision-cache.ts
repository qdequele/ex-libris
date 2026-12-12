import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { VISION_PROMPT_VERSION } from '../../../supabase/functions/_shared/vision/prompt.ts';
import type {
  VisionImageInput,
  VisionProvider,
  VisionResult,
} from '../../../supabase/functions/_shared/vision/types.ts';

/**
 * Saved model answers, so that tuning the matching never pays for the same vision call twice.
 * One file per image: `<dir>/<model>/<prompt version>[/<variant>]/<photo>/<tile label>.json`, the
 * variant naming a way of asking other than tiles alone (`whole`, `tiles+apple-ocr`…). An answer is
 * reused only for the same photo file (its SHA-256) and the same tile: replacing a photo or
 * changing the tiling makes the replay fail instead of scoring stale answers.
 */
export interface VisionCacheKey {
  dir: string;
  /** The model asked for (the primary), whatever answered in the end. */
  model: string;
  photo: string;
  photoSha256: string;
  /** How the photo was sent (see `runVariant`); `tiles` or absent: the app's tiles, no hint. */
  variant?: string;
}

interface CacheEntry {
  photoSha256: string;
  label: string;
  tile: VisionImageInput['tile'] | null;
  kind: VisionImageInput['kind'];
  savedAt: string;
  result: VisionResult;
}

export function modelSlug(model: string): string {
  return model.replace(/[^A-Za-z0-9._-]+/g, '__');
}

export function cachePath(key: VisionCacheKey, label: string): string {
  const variant = key.variant && key.variant !== 'tiles' ? [key.variant] : [];
  return join(
    key.dir,
    modelSlug(key.model),
    VISION_PROMPT_VERSION,
    ...variant,
    key.photo,
    `${label}.json`,
  );
}

export async function fileSha256(path: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
}

function labelOf(image: VisionImageInput): string {
  return image.label ?? 'photo';
}

/** Calls the real provider and saves each answer. */
export class RecordingVision implements VisionProvider {
  readonly name: VisionProvider['name'];

  constructor(
    private readonly inner: VisionProvider,
    private readonly key: VisionCacheKey,
  ) {
    this.name = inner.name;
  }

  async analyze(image: VisionImageInput): Promise<VisionResult> {
    const result = await this.inner.analyze(image);
    const label = labelOf(image);
    const entry: CacheEntry = {
      photoSha256: this.key.photoSha256,
      label,
      tile: image.tile ?? null,
      kind: image.kind,
      savedAt: new Date().toISOString(),
      result,
    };
    const path = cachePath(this.key, label);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(entry, null, 2));
    return result;
  }
}

/** Answers from the saved files only: no key, no call, no cost. */
export class ReplayVision implements VisionProvider {
  readonly name: VisionProvider['name'];

  constructor(private readonly key: VisionCacheKey) {
    this.name = key.model.startsWith('fixture/') ? 'fixture' : 'openai-compatible';
  }

  async analyze(image: VisionImageInput): Promise<VisionResult> {
    const label = labelOf(image);
    const path = cachePath(this.key, label);
    let entry: CacheEntry;
    try {
      entry = JSON.parse(await readFile(path, 'utf8')) as CacheEntry;
    } catch {
      throw new Error(
        `no saved answer for ${this.key.photo} ${label} with ${this.key.model} ` +
          `(prompt ${VISION_PROMPT_VERSION}${this.key.variant ? `, ${this.key.variant}` : ''}): ` +
          'run once with --save-vision and the same options',
      );
    }
    if (entry.photoSha256 !== this.key.photoSha256) {
      throw new Error(`${this.key.photo} changed since its answers were saved: save them again`);
    }
    if (JSON.stringify(entry.tile) !== JSON.stringify(image.tile ?? null)) {
      throw new Error(`the tiling of ${this.key.photo} changed (${label}): save the answers again`);
    }
    return entry.result;
  }
}
