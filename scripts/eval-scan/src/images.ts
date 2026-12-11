import { computeTileGrid, type TileGrid } from '@exlibris/shared';
import sharp from 'sharp';
import type { PipelineImage } from '../../../supabase/functions/_shared/scan/pipeline.ts';

/** Longest side of a photo sent whole (`--whole-photo`): what vision models read at full detail. */
export const WHOLE_PHOTO_MAX_SIDE = 1568;

/** The whole photo, upright and reduced, as one image (`--whole-photo`). */
export async function wholePhotoImage(path: string): Promise<PipelineImage> {
  const bytes = await sharp(path)
    .rotate()
    .resize(WHOLE_PHOTO_MAX_SIDE, WHOLE_PHOTO_MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 88 })
    .toBuffer();
  return {
    bytes: new Uint8Array(bytes),
    mimeType: 'image/jpeg',
    tile: null,
    label: 'whole',
    wholePhoto: true,
  };
}

/**
 * Cuts a photo the way the app does (packages/shared `computeTileGrid`): tiles from the original
 * resolution (after the grid's own downscale), JPEG, or the whole photo when it is small.
 */
export async function photoImages(
  path: string,
): Promise<{ grid: TileGrid; images: PipelineImage[] }> {
  // `rotate()` applies the EXIF orientation, as the iPhone camera roll does.
  const source = sharp(path).rotate();
  const { data: upright, info } = await source.toBuffer({ resolveWithObject: true });
  const grid = computeTileGrid(info.width, info.height);
  const scaled = sharp(upright).resize(grid.width, grid.height);
  if (grid.tiles.length === 0) {
    // Small enough to be analysed whole (≤ TILE_MAX_SIDE).
    const bytes = await scaled.jpeg({ quality: 85 }).toBuffer();
    return {
      grid,
      images: [
        { bytes: new Uint8Array(bytes), mimeType: 'image/jpeg', tile: null, label: 'photo' },
      ],
    };
  }
  const base = await scaled.toBuffer();
  const images = await Promise.all(
    grid.tiles.map(async (tile) => {
      const bytes = await sharp(base)
        .extract({
          left: tile.pixels.left,
          top: tile.pixels.top,
          width: tile.pixels.width,
          height: tile.pixels.height,
        })
        .jpeg({ quality: 85 })
        .toBuffer();
      return {
        bytes: new Uint8Array(bytes),
        mimeType: 'image/jpeg' as const,
        tile: tile.rect,
        label: `tile-${tile.index}`,
      };
    }),
  );
  return { grid, images };
}
