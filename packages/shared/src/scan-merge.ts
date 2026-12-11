import {
  bboxIoU,
  bboxOverlapRatio,
  bboxUnion,
  normalizeModelBbox,
  tileBboxToPhoto,
  touchesInnerTileEdge,
  type Bbox,
  type TileRect,
} from './scan-geometry.ts';
import { normalizeTitle, tokenSimilarity } from './scan-text.ts';
import type { VisionBook } from './scan.ts';

/**
 * Detections of several overlapping tiles of one photo, mapped to the full photo and
 * deduplicated: a spine in the overlap of two tiles is seen twice.
 */

/** Two boxes overlapping this much (IoU) are the same spine, whatever was read. */
export const MERGE_SAME_BOX_IOU = 0.5;
/** Two boxes overlapping this much (over the smaller one) are the same spine if titles agree. */
export const MERGE_OVERLAP_RATIO = 0.5;
/** Title similarity under which two overlapping detections are kept apart. */
export const MERGE_MIN_TITLE_SIMILARITY = 0.6;
/** Two pieces of a spine cut by a tile edge share at least this much of their width. */
export const MERGE_SAME_SPINE_AXIS_OVERLAP = 0.6;

/** A book detected on a photo, box in fractions of the full photo. */
export interface DetectedBook {
  title: string | null;
  author: string | null;
  confidence: number;
  bbox: Bbox | null;
  notes: string | null;
  /** The box touches an inner tile edge: the text may be cut. */
  partial: boolean;
  /** Number of tile detections merged into this one. */
  detections: number;
}

/** Image the model saw: a tile (rect in the full photo) or the whole photo (`tile` null). */
export interface VisionImage {
  tile: TileRect | null;
  /** Pixel size of that image, to convert boxes the model gave in pixels. */
  width: number;
  height: number;
}

/** Maps the model's books on one image to the full photo. */
export function toPhotoDetections(
  books: readonly VisionBook[],
  image: VisionImage,
): DetectedBook[] {
  return books.map((book) => {
    const local = normalizeModelBbox(book.bbox, image.width, image.height);
    const bbox = local && image.tile ? tileBboxToPhoto(local, image.tile) : local;
    return {
      title: book.title,
      author: book.author,
      confidence: book.confidence,
      bbox,
      notes: book.notes ?? null,
      partial: local !== null && image.tile !== null && touchesInnerTileEdge(local, image.tile),
      detections: 1,
    };
  });
}

/** Titles that may be two readings of one spine (a different volume number never is). */
function titlesAgree(a: string | null, b: string | null): boolean {
  if (!a || !b) return true;
  const ta = normalizeTitle(a);
  const tb = normalizeTitle(b);
  if (ta.volume !== null && tb.volume !== null && ta.volume !== tb.volume) return false;
  // A reading cut by a tile edge is a prefix of the full one ("Germ" / "Germinal").
  const ja = ta.tokens.join(' ');
  const jb = tb.tokens.join(' ');
  const [shorter, longer] = ja.length <= jb.length ? [ja, jb] : [jb, ja];
  if (shorter.length >= 3 && longer.startsWith(shorter)) return true;
  return tokenSimilarity(ta.tokens, tb.tokens) >= MERGE_MIN_TITLE_SIMILARITY;
}

/** Different volume numbers: two books, however the boxes overlap. */
function differentVolumes(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const va = normalizeTitle(a).volume;
  const vb = normalizeTitle(b).volume;
  return va !== null && vb !== null && va !== vb;
}

/** Overlap of two boxes along one axis, over the smaller extent (0..1). */
function axisOverlap(a0: number, a1: number, b0: number, b1: number): number {
  const overlap = Math.min(a1, b1) - Math.max(a0, b0);
  return overlap <= 0 ? 0 : overlap / Math.min(a1 - a0, b1 - b0);
}

function sameBook(a: DetectedBook, b: DetectedBook): boolean {
  if (!a.bbox || !b.bbox) return false;
  if (differentVolumes(a.title, b.title)) return false;
  if (bboxIoU(a.bbox, b.bbox) >= MERGE_SAME_BOX_IOU) return true;
  if (!titlesAgree(a.title, b.title)) return false;
  if (bboxOverlapRatio(a.bbox, b.bbox) >= MERGE_OVERLAP_RATIO) return true;
  // Two pieces of one spine cut by a tile edge along its length: same column (or row, for a
  // lying book) and overlapping lengthwise. Side-by-side spines share little width: kept apart.
  const [ax, ay, aw, ah] = a.bbox;
  const [bx, by, bw, bh] = b.bbox;
  const across = axisOverlap(ax, ax + aw, bx, bx + bw);
  const along = axisOverlap(ay, ay + ah, by, by + bh);
  const standing = ah + bh >= aw + bw;
  return standing
    ? across >= MERGE_SAME_SPINE_AXIS_OVERLAP && along > 0
    : along >= MERGE_SAME_SPINE_AXIS_OVERLAP && across > 0;
}

function reliability(d: DetectedBook): number[] {
  return [d.title ? 1 : 0, d.partial ? 0 : 1, d.confidence, d.title?.length ?? 0];
}

/** Negative when `a` is the more reliable reading: readable, not cut, confident, longer. */
function compareReliability(a: DetectedBook, b: DetectedBook): number {
  const ra = reliability(a);
  const rb = reliability(b);
  for (let i = 0; i < ra.length; i++) {
    if (ra[i]! !== rb[i]!) return rb[i]! - ra[i]!;
  }
  return 0;
}

function better(a: DetectedBook, b: DetectedBook): DetectedBook {
  return compareReliability(a, b) <= 0 ? a : b;
}

function merge(a: DetectedBook, b: DetectedBook): DetectedBook {
  const kept = better(a, b);
  const other = kept === a ? b : a;
  return {
    ...kept,
    author: kept.author ?? other.author,
    notes: kept.notes ?? other.notes,
    bbox: kept.bbox && other.bbox ? bboxUnion(kept.bbox, other.bbox) : (kept.bbox ?? other.bbox),
    confidence: Math.max(kept.confidence, other.confidence),
    partial: kept.partial && other.partial,
    detections: kept.detections + other.detections,
  };
}

/**
 * Merges the detections of all the tiles of a photo. Greedy and order-independent enough for
 * shelves: the most reliable detections absorb the others. Detections without a box are kept.
 */
export function mergeDetections(detections: readonly DetectedBook[]): DetectedBook[] {
  const ordered = [...detections].sort(compareReliability);
  const merged: DetectedBook[] = [];
  for (const detection of ordered) {
    const index = merged.findIndex((existing) => sameBook(existing, detection));
    if (index < 0) merged.push(detection);
    else merged[index] = merge(merged[index]!, detection);
  }
  // Reading order: left to right, top to bottom (rows of shelves).
  return merged.sort((a, b) => {
    if (!a.bbox || !b.bbox) return a.bbox ? -1 : b.bbox ? 1 : 0;
    const rowA = Math.floor((a.bbox[1] + a.bbox[3] / 2) * 10);
    const rowB = Math.floor((b.bbox[1] + b.bbox[3] / 2) * 10);
    return rowA - rowB || a.bbox[0] - b.bbox[0];
  });
}
