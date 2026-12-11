import { FIXTURE_PHOTO_SEARCH, FIXTURE_SHELF, type Bbox, type FixtureBook } from '@exlibris/shared';
import type { VisionImageInput, VisionProvider, VisionResult } from './types.ts';

/** Part of a book's box that must fall in a tile for the tile to "see" it. */
const MIN_VISIBLE_SHARE = 0.3;

export const FIXTURE_MODEL = 'fixture/shelf-v1';

/**
 * Deterministic vision provider (`VISION_PROVIDER=fixture`): whatever the image, it returns the
 * fixture shelf (`FIXTURE_SHELF`), or the photo-search fixture for `kind: 'search'`. For a tile,
 * only the books whose box falls in the tile are returned, cut to the tile and in tile
 * coordinates, so the tile merge is exercised like with a real model (a spine in the overlap of
 * two tiles is returned by both).
 */
export class FixtureVision implements VisionProvider {
  readonly name = 'fixture' as const;

  analyze(image: VisionImageInput): Promise<VisionResult> {
    const source = image.kind === 'search' ? FIXTURE_PHOTO_SEARCH : FIXTURE_SHELF;
    const books = image.tile
      ? visibleInTile(source, image.tile)
      : source.map((book) => toVision(book));
    return Promise.resolve({
      output: { books },
      model: FIXTURE_MODEL,
      modelsTried: [FIXTURE_MODEL],
      fallbackUsed: false,
      calls: 1,
      usage: { inputTokens: 1500, outputTokens: 60 * books.length + 20 },
      latencyMs: 0,
    });
  }
}

function toVision(book: FixtureBook, bbox: Bbox = book.bbox) {
  return {
    title: book.title,
    author: book.author,
    confidence: book.confidence,
    bbox: [...bbox],
    notes: book.notes,
  };
}

function visibleInTile(
  books: readonly FixtureBook[],
  tile: { x: number; y: number; width: number; height: number },
) {
  const visible = [];
  for (const book of books) {
    const [x, y, w, h] = book.bbox;
    const left = Math.max(x, tile.x);
    const top = Math.max(y, tile.y);
    const right = Math.min(x + w, tile.x + tile.width);
    const bottom = Math.min(y + h, tile.y + tile.height);
    if (right <= left || bottom <= top) continue;
    if ((right - left) * (bottom - top) < MIN_VISIBLE_SHARE * w * h) continue;
    const local: Bbox = [
      (left - tile.x) / tile.width,
      (top - tile.y) / tile.height,
      (right - left) / tile.width,
      (bottom - top) / tile.height,
    ];
    visible.push(toVision(book, local));
  }
  return visible;
}
