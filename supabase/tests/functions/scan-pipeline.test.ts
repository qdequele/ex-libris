import { FIXTURE_SHELF, computeTileGrid, type CatalogueHit } from '@exlibris/shared';
import { describe, expect, it } from 'vitest';
import {
  detectBooks,
  imageSize,
  mapWithConcurrency,
  matchBooks,
  toScanItems,
  type CatalogueSearch,
} from '../../functions/_shared/scan/pipeline.ts';
import { FixtureVision } from '../../functions/_shared/vision/fixture.ts';
import { VisionError, type VisionProvider } from '../../functions/_shared/vision/types.ts';

const JPEG_1x1 = Uint8Array.from(
  Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAAKABQBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
    'base64',
  ),
);

describe('imageSize', () => {
  it('reads JPEG and PNG headers', () => {
    expect(imageSize(JPEG_1x1)).toEqual({ width: 20, height: 10 });
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47]);
    new DataView(png.buffer).setUint32(16, 640);
    new DataView(png.buffer).setUint32(20, 480);
    expect(imageSize(png)).toEqual({ width: 640, height: 480 });
    expect(imageSize(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe('mapWithConcurrency', () => {
  it('bounds the work in flight and keeps the order', async () => {
    let inFlight = 0;
    let peak = 0;
    const results = await mapWithConcurrency([5, 1, 3, 2, 4], 2, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, n));
      inFlight--;
      return n * 10;
    });
    expect(results).toEqual([50, 10, 30, 20, 40]);
    expect(peak).toBe(2);
  });
});

describe('detectBooks', () => {
  it('finds each fixture book once across overlapping tiles', async () => {
    const grid = computeTileGrid(4032, 3024);
    const images = grid.tiles.map((tile) => ({
      bytes: JPEG_1x1,
      mimeType: 'image/jpeg' as const,
      tile: tile.rect,
      label: `tile-${tile.index}`,
    }));
    const { detections, stats } = await detectBooks(new FixtureVision(), images, 'shelf');
    expect(stats.visionCalls).toBe(grid.tiles.length);
    expect(detections.map((d) => d.title).sort()).toEqual(FIXTURE_SHELF.map((b) => b.title).sort());
  });

  it('fails the photo when one tile fails, with the stats so far', async () => {
    let calls = 0;
    const flaky: VisionProvider = {
      name: 'openai-compatible',
      async analyze(image) {
        if (++calls === 2) {
          throw new VisionError('Vision failed (x: HTTP 500)', {
            modelsTried: ['m'],
            calls: 3,
            usage: { inputTokens: 10, outputTokens: 0 },
          });
        }
        return new FixtureVision().analyze(image);
      },
    };
    const images = [0, 1].map((i) => ({
      bytes: JPEG_1x1,
      mimeType: 'image/jpeg' as const,
      tile: null,
      label: `${i}`,
    }));
    const error = (await detectBooks(flaky, images, 'shelf', 1).catch(
      (e: unknown) => e,
    )) as VisionError & {
      stats: { visionCalls: number };
    };
    expect(error).toBeInstanceOf(VisionError);
    expect(error.stats.visionCalls).toBe(4);
  });
});

describe('matchBooks', () => {
  it('runs one batch of queries and classifies each book', async () => {
    const seen: string[][] = [];
    const catalogue: CatalogueSearch = {
      async search(queries) {
        seen.push([...queries]);
        return queries.map((q): CatalogueHit[] =>
          q.startsWith('Germinal')
            ? [
                {
                  id: 'OL118986W',
                  title: 'Germinal',
                  subtitle: null,
                  authors: ['Émile Zola'],
                  cover_id: 1,
                  first_publish_year: 1885,
                  editions_count: 149,
                  _rankingScore: 0.86,
                },
              ]
            : [],
        );
      },
    };
    const books = [
      { title: 'Germinal', author: 'Zola' },
      { title: null, author: null },
      { title: 'Inconnu au bataillon', author: null },
    ];
    const matches = await matchBooks(books, catalogue);
    expect(seen).toEqual([['Germinal Zola', 'Germinal', 'Inconnu au bataillon']]);
    expect(matches.map((m) => m.status)).toEqual(['matched', 'not_found', 'not_found']);

    const items = toScanItems(
      books.map((b) => ({
        ...b,
        confidence: 0.9,
        bbox: null,
        notes: null,
        partial: false,
        detections: 1,
      })),
      matches,
    );
    expect(items[0]).toMatchObject({
      match_status: 'matched',
      proposed_work_id: 'OL118986W',
      unreadable: false,
    });
    expect(items[1]).toMatchObject({ match_status: 'not_found', unreadable: true, candidates: [] });
  });
});
