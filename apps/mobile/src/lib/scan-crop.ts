import type { Bbox } from '@exlibris/shared';

/**
 * Geometry of the review screen: a spine crop is drawn from the full photo and the item's
 * `bbox` (fractions of the photo); there is no crop file on the server. Pure.
 */

export type Size = { width: number; height: number };

/** iPhone photos are 4:3; used until the real size of a photo is known. */
export const DEFAULT_PHOTO_SIZE: Size = { width: 4032, height: 3024 };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** A bbox grown by `pad` (fraction of the box size, each side), clamped to the photo. */
export function padBbox([x, y, w, h]: Bbox, pad: number): Bbox {
  const x0 = clamp(x - w * pad, 0, 1);
  const y0 = clamp(y - h * pad, 0, 1);
  const x1 = clamp(x + w * (1 + pad), 0, 1);
  const y1 = clamp(y + h * (1 + pad), 0, 1);
  return [x0, y0, Math.max(x1 - x0, 1e-6), Math.max(y1 - y0, 1e-6)];
}

/** Pixel crop rectangle of a bbox in an image of `size` (for expo-image-manipulator). */
export function bboxToPixelRect(
  bbox: Bbox,
  size: Size,
  pad = 0,
): { originX: number; originY: number; width: number; height: number } {
  const [x, y, w, h] = padBbox(bbox, pad);
  const originX = clamp(Math.floor(x * size.width + 1e-6), 0, size.width - 1);
  const originY = clamp(Math.floor(y * size.height + 1e-6), 0, size.height - 1);
  const right = clamp(Math.ceil((x + w) * size.width - 1e-6), originX + 1, size.width);
  const bottom = clamp(Math.ceil((y + h) * size.height - 1e-6), originY + 1, size.height);
  return { originX, originY, width: right - originX, height: bottom - originY };
}

/**
 * How to show the part of a photo inside `bbox` in a frame of at most `max`: a clipped view of
 * `width` × `height` holding the whole photo at `imageWidth` × `imageHeight`, shifted by
 * `left` / `top` (negative). The crop keeps its proportions.
 */
export type CropLayout = {
  width: number;
  height: number;
  imageWidth: number;
  imageHeight: number;
  left: number;
  top: number;
};

export function cropLayout(bbox: Bbox, photo: Size, max: Size, pad = 0.04): CropLayout {
  const [x, y, w, h] = padBbox(bbox, pad);
  const cropWidth = w * photo.width;
  const cropHeight = h * photo.height;
  const scale = Math.min(max.width / cropWidth, max.height / cropHeight);
  return {
    width: Math.round(cropWidth * scale),
    height: Math.round(cropHeight * scale),
    imageWidth: photo.width * scale,
    imageHeight: photo.height * scale,
    left: -x * photo.width * scale,
    top: -y * photo.height * scale,
  };
}

/** Size of a photo drawn to fit `frame` (contain), and its offset inside the frame. */
export function fitContain(photo: Size, frame: Size): Size & { left: number; top: number } {
  const scale = Math.min(frame.width / photo.width, frame.height / photo.height);
  const width = photo.width * scale;
  const height = photo.height * scale;
  return { width, height, left: (frame.width - width) / 2, top: (frame.height - height) / 2 };
}

/**
 * The box under a tap at (`x`, `y`) in fractions of the photo: the smallest box containing the
 * point (spines are narrow and may overlap), or null.
 */
export function hitTestBoxes<T extends { id: string; bbox: Bbox | null }>(
  boxes: readonly T[],
  x: number,
  y: number,
  slop = 0.01,
): T | null {
  let best: T | null = null;
  let bestArea = Number.POSITIVE_INFINITY;
  for (const box of boxes) {
    if (!box.bbox) continue;
    const [bx, by, bw, bh] = box.bbox;
    const inside = x >= bx - slop && x <= bx + bw + slop && y >= by - slop && y <= by + bh + slop;
    if (inside && bw * bh < bestArea) {
      best = box;
      bestArea = bw * bh;
    }
  }
  return best;
}
