import {
  BOOKS_DISTINCT,
  BOOKS_INDEX,
  MATCH_SEARCH_LIMIT,
  buildMatchQueries,
  classifyMatch,
  mergeDetections,
  toPhotoDetections,
  type CatalogueHit,
  type DetectedBook,
  type MatchResult,
  type TileRect,
} from '@exlibris/shared';
import type { MeiliClient } from '../meili.ts';
import type { VisionImageInput, VisionProvider, VisionUsage } from '../vision/types.ts';

/**
 * The scan pipeline, shared by the `scan-shelf` and `photo-search` functions and the evaluation
 * harness (`scripts/eval-scan`): vision on each image (bounded concurrency), mapping of the boxes
 * to the full photo, merge across tiles, then matching against the catalogue.
 */

/** Vision calls in flight for one photo. */
export const VISION_CONCURRENCY = 3;
/** Queries per Meilisearch multi-search request. */
const QUERIES_PER_REQUEST = 60;

/** One image to analyse: a tile (rect in the full photo) or the whole photo (`tile` null). */
export interface PipelineImage {
  bytes: Uint8Array;
  mimeType: 'image/jpeg' | 'image/png';
  tile: TileRect | null;
  label: string;
  /** A whole shelf photo rather than a tile (see `VisionImageInput.wholePhoto`). */
  wholePhoto?: boolean;
  /** OCR lines of this image, given to the model as a hint. */
  ocr?: VisionImageInput['ocr'];
}

export interface VisionStats {
  provider: string;
  /** Model of the last successful call (the fallback when it was needed). */
  model: string | null;
  modelsTried: string[];
  fallbackUsed: boolean;
  visionCalls: number;
  usage: VisionUsage;
  /** Sum of the vision calls' latencies. */
  visionLatencyMs: number;
}

/** Pixel size of a JPEG or PNG, read from its header; null when unknown. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  // PNG: signature, then IHDR width and height (big-endian) at 16 and 20.
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  // JPEG: walk the segments up to a start-of-frame marker.
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    const marker = bytes[offset + 1]!;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = (bytes[offset + 2]! << 8) | bytes[offset + 3]!;
    const isFrame =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      const height = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
      const width = (bytes[offset + 7]! << 8) | bytes[offset + 8]!;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset += 2 + length;
  }
  return null;
}

/** Runs `task` over `items` with at most `limit` in flight; results keep the input order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]!, index);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Vision on every image, boxes mapped to the full photo, detections merged across tiles. Any
 * vision failure fails the whole photo (a photo with a missing tile would silently lose books):
 * the error propagates, with the stats gathered so far attached as `stats`.
 */
export async function detectBooks(
  vision: VisionProvider,
  images: readonly PipelineImage[],
  kind: VisionImageInput['kind'],
  concurrency = VISION_CONCURRENCY,
): Promise<{ detections: DetectedBook[]; stats: VisionStats }> {
  const stats: VisionStats = {
    provider: vision.name,
    model: null,
    modelsTried: [],
    fallbackUsed: false,
    visionCalls: 0,
    usage: { inputTokens: 0, outputTokens: 0 },
    visionLatencyMs: 0,
  };
  const record = (details: {
    modelsTried: string[];
    calls: number;
    usage: VisionUsage;
    latencyMs?: number;
  }) => {
    for (const model of details.modelsTried) {
      if (!stats.modelsTried.includes(model)) stats.modelsTried.push(model);
    }
    stats.visionCalls += details.calls;
    stats.usage.inputTokens += details.usage.inputTokens;
    stats.usage.outputTokens += details.usage.outputTokens;
    stats.visionLatencyMs += details.latencyMs ?? 0;
  };
  try {
    const perImage = await mapWithConcurrency(images, concurrency, async (image) => {
      const result = await vision.analyze({
        bytes: image.bytes,
        mimeType: image.mimeType,
        kind,
        label: image.label,
        tile: image.tile,
        ...(image.wholePhoto ? { wholePhoto: true } : {}),
        ...(image.ocr?.length ? { ocr: image.ocr } : {}),
      });
      record(result);
      stats.model = result.model;
      stats.fallbackUsed ||= result.fallbackUsed;
      const size = imageSize(image.bytes) ?? { width: 1, height: 1 };
      return toPhotoDetections(result.output.books, { tile: image.tile, ...size });
    });
    return { detections: mergeDetections(perImage.flat()), stats };
  } catch (error) {
    if (error && typeof error === 'object' && 'calls' in error) {
      record(error as { modelsTried: string[]; calls: number; usage: VisionUsage });
    }
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), { stats });
  }
}

/** Catalogue search for the matching: one multi-search for all the books of a photo. */
export interface CatalogueSearch {
  /** Hits of each query, in order. */
  search(queries: readonly string[]): Promise<CatalogueHit[][]>;
}

const HIT_FIELDS = [
  'id',
  'title',
  'subtitle',
  'authors',
  'cover_id',
  'first_publish_year',
  'editions_count',
] as const;

export function meiliCatalogue(meili: MeiliClient): CatalogueSearch {
  return {
    async search(queries) {
      const results: CatalogueHit[][] = [];
      for (let i = 0; i < queries.length; i += QUERIES_PER_REQUEST) {
        const batch = queries.slice(i, i + QUERIES_PER_REQUEST);
        const answers = await meili.multiSearch<CatalogueHit>(
          batch.map((q) => ({
            indexUid: BOOKS_INDEX,
            q,
            // One edition per work: the best-matching title, French editions first.
            distinct: BOOKS_DISTINCT,
            limit: MATCH_SEARCH_LIMIT,
            showRankingScore: true,
            attributesToRetrieve: HIT_FIELDS,
          })),
        );
        results.push(...answers.map((answer) => answer.hits));
      }
      return results;
    },
  };
}

/** Catalogue hits of each read book (unreadable ones need no query), in one multi-search. */
export async function searchBooks(
  books: readonly { title: string | null; author: string | null }[],
  catalogue: CatalogueSearch,
): Promise<CatalogueHit[][]> {
  const queriesPerBook = books.map((book) => buildMatchQueries(book));
  const hits = await catalogue.search(queriesPerBook.flat());
  let offset = 0;
  return queriesPerBook.map((queries) => {
    const bookHits = hits.slice(offset, offset + queries.length).flat();
    offset += queries.length;
    return bookHits;
  });
}

/** Matches each read book against the catalogue. */
export async function matchBooks(
  books: readonly { title: string | null; author: string | null }[],
  catalogue: CatalogueSearch,
): Promise<MatchResult[]> {
  const hits = await searchBooks(books, catalogue);
  return books.map((book, index) => classifyMatch(book, hits[index]!));
}

/** A `scan_items` row as `scan_photo_complete` takes it (`p_items`). */
export interface ScanItemPayload {
  raw_title: string | null;
  raw_author: string | null;
  confidence: number;
  bbox: [number, number, number, number] | null;
  notes: string | null;
  unreadable: boolean;
  match_status: MatchResult['status'];
  proposed_work_id: string | null;
  candidates: MatchResult['candidates'];
}

export function toScanItems(
  detections: readonly DetectedBook[],
  matches: readonly MatchResult[],
): ScanItemPayload[] {
  return detections.map((detection, index) => {
    const match = matches[index]!;
    const notes = [detection.notes, detection.partial ? 'cut at a tile edge' : null]
      .filter(Boolean)
      .join('; ');
    return {
      raw_title: detection.title,
      raw_author: detection.author,
      confidence: Math.round(detection.confidence * 1000) / 1000,
      bbox: detection.bbox,
      notes: notes === '' ? null : notes.slice(0, 500),
      unreadable: !detection.title,
      match_status: match.status,
      proposed_work_id: match.workId,
      candidates: match.candidates,
    };
  });
}
