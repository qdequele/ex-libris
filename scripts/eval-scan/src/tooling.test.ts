import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_MATCH_THRESHOLDS, type CatalogueHit, type DetectedBook } from '@exlibris/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FixtureVision } from '../../../supabase/functions/_shared/vision/fixture.ts';
import type { VisionImageInput } from '../../../supabase/functions/_shared/vision/types.ts';
import { listPhotos, splitOf } from './annotations.ts';
import { catalogueConfig, loadEnv, parseEnvFile, visionApiKey } from './env.ts';
import { resolveModels, scorePrepared, type PreparedPhoto } from './run.ts';
import { AMBIGUOUS_GRID, MATCHED_GRID, combinations, parseThresholds, sweep } from './sweep.ts';
import { RecordingVision, ReplayVision } from './vision-cache.ts';

const envOf =
  (values: Record<string, string>) =>
  (name: string): string | undefined =>
    values[name];

describe('environment', () => {
  it('parses env files, optionally keeping some names only', () => {
    const text = '# comment\nA=1\nexport B="two"\nC=\nD=4';
    expect(parseEnvFile(text)).toEqual({ A: '1', B: 'two', D: '4' });
    expect(parseEnvFile(text, new Set(['B']))).toEqual({ B: 'two' });
  });

  it('reads only the Gateway key and the eval catalogue from the root .env.local', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'eval-env-'));
    try {
      const rootEnvLocal = join(dir, 'root');
      const functionsEnv = join(dir, 'functions');
      await writeFile(rootEnvLocal, 'GATEWAY_API_KEY=gw\nMEILI_ADMIN_KEY=admin\nMEILI_URL=remote');
      await writeFile(functionsEnv, 'MEILI_URL=local\nMEILI_TENANT_PARENT_KEY=parent');
      const env = loadEnv({ rootEnvLocal, functionsEnv });
      expect(env('GATEWAY_API_KEY')).toBe('gw');
      expect(env('MEILI_ADMIN_KEY')).toBeUndefined();
      expect(env('MEILI_URL')).toBe('local');
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it('takes VISION_API_KEY, else GATEWAY_API_KEY', () => {
    expect(visionApiKey(envOf({ GATEWAY_API_KEY: 'g' }))).toBe('g');
    expect(visionApiKey(envOf({ GATEWAY_API_KEY: 'g', VISION_API_KEY: 'v' }))).toBe('v');
  });

  it('searches the eval catalogue when both variables are set, else the local one', () => {
    expect(catalogueConfig(envOf({ EVAL_MEILI_URL: 'u', EVAL_MEILI_KEY: 'k' }))).toMatchObject({
      url: 'u',
      apiKey: 'k',
      label: 'EVAL_MEILI_URL',
    });
    expect(catalogueConfig(envOf({ MEILI_TENANT_PARENT_KEY: 'p' }))).toMatchObject({
      url: 'http://localhost:7711',
      apiKey: 'p',
    });
    expect(() => catalogueConfig(envOf({ EVAL_MEILI_URL: 'u' }))).toThrow(/both/);
    expect(() => catalogueConfig(envOf({}))).toThrow(/No catalogue/);
  });

  it('measures a named model alone, unless a fallback is named', () => {
    const env = envOf({ VISION_FALLBACK_MODEL: 'openai/x' });
    expect(resolveModels(env, 'openai-compatible', 'google/y', undefined)).toEqual({
      model: 'google/y',
      fallbackModel: null,
    });
    expect(resolveModels(env, 'openai-compatible', 'google/y', 'openai/z').fallbackModel).toBe(
      'openai/z',
    );
    expect(resolveModels(env, 'openai-compatible', undefined, undefined)).toEqual({
      model: 'anthropic/claude-sonnet-5-5',
      fallbackModel: 'openai/x',
    });
    expect(resolveModels(env, 'openai-compatible', undefined, 'none').fallbackModel).toBeNull();
  });
});

describe('saved vision answers', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'eval-cache-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true });
  });

  const image: VisionImageInput = {
    bytes: new Uint8Array([1, 2, 3]),
    mimeType: 'image/jpeg',
    kind: 'shelf',
    label: 'tile-0',
    tile: { x: 0, y: 0, width: 0.6, height: 1 },
  };

  it('replays what was saved, for the same photo and tile only', async () => {
    const key = { dir, model: 'anthropic/m', photo: 'salon', photoSha256: 'abc' };
    const saved = await new RecordingVision(new FixtureVision(), key).analyze(image);
    const replay = new ReplayVision(key);
    expect(replay.name).toBe('openai-compatible');
    await expect(replay.analyze(image)).resolves.toEqual(saved);
    await expect(new ReplayVision({ ...key, photoSha256: 'other' }).analyze(image)).rejects.toThrow(
      /changed/,
    );
    await expect(
      replay.analyze({ ...image, tile: { x: 0.4, y: 0, width: 0.6, height: 1 } }),
    ).rejects.toThrow(/tiling/);
    await expect(replay.analyze({ ...image, label: 'tile-1' })).rejects.toThrow(/--save-vision/);
    await expect(
      new ReplayVision({ ...key, model: 'google/other' }).analyze(image),
    ).rejects.toThrow(/no saved answer/);
  });
});

describe('split', () => {
  it('is fixed by the name and holds out about a third', () => {
    const names = Array.from({ length: 300 }, (_, i) => `photo-${i}`);
    expect(splitOf('salon-1')).toBe(splitOf('salon-1'));
    const held = names.filter((name) => splitOf(name) === 'holdout').length;
    expect(held).toBeGreaterThan(70);
    expect(held).toBeLessThan(130);
  });
});

let nextId = 1;
function hit(title: string, authors: string[], score: number): CatalogueHit {
  return {
    id: `OL${nextId++}W`,
    title,
    subtitle: null,
    authors,
    cover_id: null,
    first_publish_year: null,
    editions_count: 10,
    _rankingScore: score,
  };
}

function detection(title: string, author: string | null): DetectedBook {
  return { title, author, confidence: 0.9, bbox: null, notes: null, partial: false, detections: 1 };
}

function prepared(
  books: { title: string; author: string }[],
  read: { book: DetectedBook; hits: CatalogueHit[] }[],
): PreparedPhoto {
  return {
    name: 'p',
    split: 'train',
    books,
    inCatalogue: books.map(() => true),
    detections: read.map((item) => item.book),
    hits: read.map((item) => item.hits),
    tiles: 1,
    model: 'm',
    fallbackUsed: false,
    visionCalls: 1,
    inputTokens: 0,
    outputTokens: 0,
    visionLatencyMs: 0,
    wallMs: 0,
    error: null,
  };
}

describe('sweep', () => {
  it('lists every combination of a grid', () => {
    const count = (grid: object) =>
      Object.values(grid).reduce((n: number, values: number[]) => n * values.length, 1);
    expect(combinations(DEFAULT_MATCH_THRESHOLDS, MATCHED_GRID)).toHaveLength(count(MATCHED_GRID));
    expect(combinations(DEFAULT_MATCH_THRESHOLDS, AMBIGUOUS_GRID)).toHaveLength(
      count(AMBIGUOUS_GRID),
    );
  });

  it('matches more books right without losing precision', () => {
    // Germinal ranks low (0.45): ambiguous with the defaults (0.5), matched with a lower bar.
    const photo = prepared(
      [
        { title: 'Germinal', author: 'Émile Zola' },
        { title: 'Candide', author: 'Voltaire' },
      ],
      [
        { book: detection('Germinal', 'Zola'), hits: [hit('Germinal', ['Émile Zola'], 0.45)] },
        { book: detection('Candide', 'Voltaire'), hits: [hit('Candide', ['Voltaire'], 0.95)] },
      ],
    );
    expect(scorePrepared(photo)).toMatchObject({ matched: 1, matchedCorrect: 1, found: 2 });
    const result = sweep([photo]);
    expect(result.reachedTarget).toBe(true);
    expect(result.best.totals).toMatchObject({ matched: 2, matchedCorrect: 2, precision: 1 });
    expect(result.best.thresholds.minRankingScore).toBeLessThanOrEqual(0.4);
  });

  it('parses a thresholds file over the defaults and rejects unknown keys', () => {
    expect(parseThresholds({ minMargin: 0.08 })).toEqual({
      ...DEFAULT_MATCH_THRESHOLDS,
      minMargin: 0.08,
    });
    expect(() => parseThresholds({ minMargn: 0.08 })).toThrow(/thresholds file/);
  });
});

describe('listPhotos', () => {
  it('keeps one file per photo, the JPEG rather than the HEIC', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'eval-photos-'));
    try {
      for (const file of ['IMG_1.HEIC', 'IMG_1.jpeg', 'IMG_2.heic', 'notes.txt']) {
        await writeFile(join(dir, file), '');
      }
      const photos = await listPhotos(dir);
      expect(photos.map((photo) => photo.imagePath.slice(dir.length + 1))).toEqual([
        'IMG_1.jpeg',
        'IMG_2.heic',
      ]);
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});
