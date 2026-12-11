import { z } from 'zod';

/**
 * Geometry of a shelf scan. Every box is `[x, y, width, height]` in fractions (0..1) of the
 * full photo, top-left origin, so it does not depend on the resolution the app or the model saw.
 */

/** Long side of the full photo uploaded to Storage (`{photo_id}.jpg`), in pixels. */
export const FULL_PHOTO_MAX_SIDE = 2400;
/**
 * Long side of a tile, in pixels: the size above which Claude downsamples an image, so a tile
 * is seen at full resolution.
 */
export const TILE_MAX_SIDE = 1568;
/** Overlap between neighbouring tiles, as a fraction of the tile size. */
export const TILE_OVERLAP = 0.15;
/**
 * Most tiles cut from one photo (one vision call each). A larger photo is first scaled down by
 * `TileGrid.scale` so that its grid fits.
 */
export const MAX_TILES = 12;
/** A photo whose long side is at most this is analysed whole, without tiles. */
export const NO_TILES_MAX_SIDE = TILE_MAX_SIDE;

export const BboxSchema = z
  .tuple([z.number(), z.number(), z.number(), z.number()])
  .refine(
    ([x, y, w, h]) => x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1.0001 && y + h <= 1.0001,
    'bbox must be [x, y, w, h] in fractions of the image',
  );
export type Bbox = [x: number, y: number, width: number, height: number];

/** A tile rectangle in fractions (0..1) of the full photo. */
export const TileRectSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    width: z.number().gt(0).max(1),
    height: z.number().gt(0).max(1),
  })
  .refine((t) => t.x + t.width <= 1.0001 && t.y + t.height <= 1.0001, 'tile outside the photo');
export type TileRect = z.infer<typeof TileRectSchema>;

/** Pixel rectangle to crop from the (scaled) source image. */
export interface PixelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Tile {
  /** Position in the grid, row by row: the tile is stored as `tile-{index}.jpg`. */
  index: number;
  /** Fractions of the full photo: stored in `scan_photos.tiles[index]`. */
  rect: TileRect;
  /** Crop rectangle in pixels of the source scaled by `TileGrid.scale`. */
  pixels: PixelRect;
}

export interface TileGrid {
  /**
   * Factor (≤ 1) to apply to the original photo before cutting the tiles, so that the grid
   * holds at most `MAX_TILES` tiles. 1 for most iPhone photos (12 MP: 3 × 3 tiles).
   */
  scale: number;
  /** Size of the scaled source, in pixels: store it as `scan_photos.width` / `height`. */
  width: number;
  height: number;
  columns: number;
  rows: number;
  /** Empty when the photo is small enough to be analysed whole. */
  tiles: Tile[];
}

export interface TileGridOptions {
  maxTileSide?: number;
  overlap?: number;
  maxTiles?: number;
}

/** Fewest tiles of at most `maxSide` px, overlapping by `overlap`, covering `length` px. */
function tilesAlong(length: number, maxSide: number, overlap: number): number {
  if (length <= maxSide) return 1;
  // n tiles of size t cover t * (n - (n - 1) * overlap).
  return Math.ceil((length / maxSide - overlap) / (1 - overlap));
}

function spans(length: number, count: number, overlap: number): { start: number; size: number }[] {
  if (count === 1) return [{ start: 0, size: length }];
  const size = length / (count - (count - 1) * overlap);
  const step = size * (1 - overlap);
  return Array.from({ length: count }, (_, i) => ({ start: i * step, size }));
}

/**
 * Overlapping tiles for a photo of `width` × `height` px (the original resolution). Pure: the
 * app uses it to cut the tiles, the tests and the evaluation harness to reproduce them.
 */
export function computeTileGrid(
  width: number,
  height: number,
  options: TileGridOptions = {},
): TileGrid {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw new Error(`Invalid photo size ${width}×${height}`);
  }
  const maxSide = options.maxTileSide ?? TILE_MAX_SIDE;
  const overlap = options.overlap ?? TILE_OVERLAP;
  const maxTiles = options.maxTiles ?? MAX_TILES;

  let scale = 1;
  let w = Math.round(width);
  let h = Math.round(height);
  if (Math.max(w, h) <= Math.min(maxSide, NO_TILES_MAX_SIDE)) {
    return { scale, width: w, height: h, columns: 1, rows: 1, tiles: [] };
  }
  // Shrink until the grid fits (5 % steps: a few iterations at most).
  while (tilesAlong(w, maxSide, overlap) * tilesAlong(h, maxSide, overlap) > maxTiles) {
    scale *= 0.95;
    w = Math.round(width * scale);
    h = Math.round(height * scale);
  }
  const columns = tilesAlong(w, maxSide, overlap);
  const rows = tilesAlong(h, maxSide, overlap);
  const xs = spans(w, columns, overlap);
  const ys = spans(h, rows, overlap);
  const tiles: Tile[] = [];
  for (const [row, ySpan] of ys.entries()) {
    for (const [column, xSpan] of xs.entries()) {
      const left = Math.round(xSpan.start);
      const top = Math.round(ySpan.start);
      // Last row/column ends exactly on the edge; sizes never exceed maxSide.
      const right = column === columns - 1 ? w : Math.round(xSpan.start + xSpan.size);
      const bottom = row === rows - 1 ? h : Math.round(ySpan.start + ySpan.size);
      tiles.push({
        index: tiles.length,
        rect: { x: left / w, y: top / h, width: (right - left) / w, height: (bottom - top) / h },
        pixels: { left, top, width: right - left, height: bottom - top },
      });
    }
  }
  return { scale, width: w, height: h, columns, rows, tiles };
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/**
 * Turns a box returned by the model into fractions of the image it saw. The prompt asks for
 * fractions; a box with a value above 1 is taken as pixels of that image. Returns null when the
 * box is unusable (not four finite numbers, empty after clamping).
 */
export function normalizeModelBbox(
  bbox: readonly number[] | null | undefined,
  imageWidth: number,
  imageHeight: number,
): Bbox | null {
  if (!bbox || bbox.length !== 4 || !bbox.every((v) => Number.isFinite(v))) return null;
  let [x, y, w, h] = bbox as [number, number, number, number];
  if (Math.max(x, y, w, h) > 1.0001) {
    x /= imageWidth;
    w /= imageWidth;
    y /= imageHeight;
    h /= imageHeight;
  }
  const x0 = clamp01(x);
  const y0 = clamp01(y);
  const x1 = clamp01(x + w);
  const y1 = clamp01(y + h);
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return null;
  return [x0, y0, x1 - x0, y1 - y0];
}

/** Maps a box in fractions of a tile to fractions of the full photo. */
export function tileBboxToPhoto(bbox: Bbox, tile: TileRect): Bbox {
  const [x, y, w, h] = bbox;
  return [tile.x + x * tile.width, tile.y + y * tile.height, w * tile.width, h * tile.height];
}

export function bboxArea([, , w, h]: Bbox): number {
  return w * h;
}

export function bboxIntersection(a: Bbox, b: Bbox): number {
  const width = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const height = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  return width > 0 && height > 0 ? width * height : 0;
}

/** Intersection over union, 0..1. */
export function bboxIoU(a: Bbox, b: Bbox): number {
  const inter = bboxIntersection(a, b);
  if (inter === 0) return 0;
  return inter / (bboxArea(a) + bboxArea(b) - inter);
}

/** Intersection over the smaller box, 0..1: 1 when one box contains the other. */
export function bboxOverlapRatio(a: Bbox, b: Bbox): number {
  const inter = bboxIntersection(a, b);
  if (inter === 0) return 0;
  return inter / Math.min(bboxArea(a), bboxArea(b));
}

export function bboxUnion(a: Bbox, b: Bbox): Bbox {
  const x = Math.min(a[0], b[0]);
  const y = Math.min(a[1], b[1]);
  return [x, y, Math.max(a[0] + a[2], b[0] + b[2]) - x, Math.max(a[1] + a[3], b[1] + b[3]) - y];
}

/**
 * True when the box (fractions of the tile) touches an edge of the tile that is not an edge of
 * the photo: the spine is probably cut and its text partial.
 */
export function touchesInnerTileEdge(bbox: Bbox, tile: TileRect, margin = 0.01): boolean {
  const [x, y, w, h] = bbox;
  const eps = 1e-6;
  return (
    (x <= margin && tile.x > eps) ||
    (y <= margin && tile.y > eps) ||
    (x + w >= 1 - margin && tile.x + tile.width < 1 - eps) ||
    (y + h >= 1 - margin && tile.y + tile.height < 1 - eps)
  );
}
