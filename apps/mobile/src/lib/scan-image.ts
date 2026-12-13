import { computeTileGrid, FULL_PHOTO_MAX_SIDE, type TileGrid } from '@exlibris/shared';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat, type ImageRef } from 'expo-image-manipulator';

/**
 * On-device image work of the shelf scan and the photo search (expo-image-manipulator). Big
 * photos are handled one image at a time: every intermediate image and file is released as soon
 * as it has been used, so a 48 MP photo never holds more than the source plus one tile.
 */

const FULL_QUALITY = 0.85;
const TILE_QUALITY = 0.9;
const THUMB_SIDE = 240;

/** Renders a manipulation and releases its context. */
async function render(
  source: string | ImageRef,
  edit: (context: ReturnType<typeof ImageManipulator.manipulate>) => void = () => undefined,
): Promise<ImageRef> {
  const context = ImageManipulator.manipulate(source);
  try {
    edit(context);
    return await context.renderAsync();
  } finally {
    context.release();
  }
}

/** Saves an image as a JPEG file, releases it, and returns the file URI. */
async function saveJpeg(image: ImageRef, quality: number): Promise<string> {
  try {
    const result = await image.saveAsync({ format: SaveFormat.JPEG, compress: quality });
    return result.uri;
  } finally {
    image.release();
  }
}

/** Resize keeping the ratio so that the long side is at most `maxSide` (no upscaling). */
function fitLongSide(width: number, height: number, maxSide: number) {
  if (Math.max(width, height) <= maxSide) return null;
  return width >= height ? { width: maxSide } : { height: maxSide };
}

export function deleteFile(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch (error) {
    console.warn('Could not delete a temporary image', error);
  }
}

export async function readBytes(uri: string): Promise<ArrayBuffer> {
  return new File(uri).arrayBuffer();
}

export type PreparedShelfPhoto = {
  grid: TileGrid;
  /** Calls `upload` with each file (full photo first, then the tiles in order), one at a time. */
  forEachFile: (
    upload: (file: { kind: 'full' | 'tile'; index: number; uri: string }) => Promise<void>,
  ) => Promise<void>;
  /** A small JPEG for the thumbnail strip. */
  thumbnail: () => Promise<string>;
  release: () => void;
};

/**
 * Loads a shelf photo and computes its tile grid (shared `computeTileGrid`, on the original
 * resolution), or none with `tiles: false`. The returned object produces the files lazily so
 * only one exists at a time.
 */
export async function prepareShelfPhoto(
  uri: string,
  options: { tiles: boolean } = { tiles: true },
): Promise<PreparedShelfPhoto> {
  let base = await render(uri);
  const cut = computeTileGrid(base.width, base.height);
  // Sent whole (with the text read on the phone): the full photo only, no tiles.
  const grid = options.tiles ? cut : { ...cut, tiles: [] };
  if (grid.scale < 1 || base.width !== grid.width || base.height !== grid.height) {
    const scaled = await render(base, (c) => c.resize({ width: grid.width, height: grid.height }));
    base.release();
    base = scaled;
  }
  const source = base;
  let released = false;

  return {
    grid,
    async forEachFile(upload) {
      const fullResize = fitLongSide(source.width, source.height, FULL_PHOTO_MAX_SIDE);
      const full = await render(source, (c) => {
        if (fullResize) c.resize(fullResize);
      });
      const fullUri = await saveJpeg(full, FULL_QUALITY);
      try {
        await upload({ kind: 'full', index: 0, uri: fullUri });
      } finally {
        deleteFile(fullUri);
      }
      for (const tile of grid.tiles) {
        const image = await render(source, (c) =>
          c.crop({
            originX: tile.pixels.left,
            originY: tile.pixels.top,
            width: tile.pixels.width,
            height: tile.pixels.height,
          }),
        );
        const tileUri = await saveJpeg(image, TILE_QUALITY);
        try {
          await upload({ kind: 'tile', index: tile.index, uri: tileUri });
        } finally {
          deleteFile(tileUri);
        }
      }
    },
    async thumbnail() {
      const resize = fitLongSide(source.width, source.height, THUMB_SIDE);
      const thumb = await render(source, (c) => {
        if (resize) c.resize(resize);
      });
      return saveJpeg(thumb, 0.7);
    },
    release() {
      if (released) return;
      released = true;
      source.release();
    },
  };
}

/** One image of at most `maxSide` px on the long side, as a JPEG file (photo search). */
export async function resizeForSearch(uri: string, maxSide: number): Promise<string> {
  const source = await render(uri);
  try {
    const resize = fitLongSide(source.width, source.height, maxSide);
    const image = await render(source, (c) => {
      if (resize) c.resize(resize);
    });
    return await saveJpeg(image, FULL_QUALITY);
  } finally {
    source.release();
  }
}
