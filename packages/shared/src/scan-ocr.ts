import { z } from 'zod';
import { BboxSchema, type TileRect } from './scan-geometry.ts';

/**
 * Text read on the phone by Apple's text recognition (Vision framework) before a shelf photo is
 * sent: the lines go with the photo to the vision model, which takes exact spellings from them,
 * and their size tells the app, before anything is sent, whether the titles are big enough.
 */

/** Most lines kept for one photo (a dense shelf gives ~100). */
export const OCR_MAX_LINES = 400;
/** Longest line kept, in characters. */
export const OCR_MAX_TEXT_LENGTH = 200;

/** A line of text and its box, `[x, y, width, height]` in fractions of the upright photo. */
export const OcrLineSchema = z.object({
  text: z.string().min(1).max(OCR_MAX_TEXT_LENGTH),
  confidence: z.number().min(0).max(1),
  box: BboxSchema,
});
export type OcrLine = z.infer<typeof OcrLineSchema>;

export const OcrLinesSchema = z.array(OcrLineSchema).max(OCR_MAX_LINES);

/**
 * Smallest median text size for a photo to be read well, as a fraction of the photo's long side
 * (the thickness of a line of text: its height, or its width for a vertical spine). About 14 px
 * on the 1568 px image the model sees; the test shelves (2026-12-12) were 17 to 33 thousandths.
 */
export const MIN_LEGIBLE_TEXT_SIZE = 0.009;
/** Letters a line needs to count as a word (not "N°", a price or a publisher's logo letter). */
const MIN_WORD_LETTERS = 4;

export type Legibility =
  /** Titles big enough. */
  | { verdict: 'ok'; lines: number; textSize: number }
  /** Text found, but small: the user should come closer. */
  | { verdict: 'too_small'; lines: number; textSize: number }
  /** No word at all: too far, blurred, too dark, or not books. */
  | { verdict: 'no_text'; lines: 0; textSize: 0 };

/** Whether a shelf photo's text is big enough, from Apple's lines and the photo's size. */
export function assessLegibility(
  lines: readonly OcrLine[],
  width: number,
  height: number,
): Legibility {
  const longSide = Math.max(width, height);
  const sizes = lines
    .filter((line) => line.text.replace(/[^\p{L}]/gu, '').length >= MIN_WORD_LETTERS)
    .map((line) => Math.min(line.box[2] * width, line.box[3] * height) / longSide)
    .sort((a, b) => a - b);
  if (sizes.length === 0 || longSide <= 0) return { verdict: 'no_text', lines: 0, textSize: 0 };
  const textSize = sizes[Math.floor(sizes.length / 2)]!;
  return {
    verdict: textSize >= MIN_LEGIBLE_TEXT_SIZE ? 'ok' : 'too_small',
    lines: sizes.length,
    textSize,
  };
}

/**
 * The lines of a tile, in the tile's own fractions: those whose centre lies in the tile, their
 * box clipped to it. `tile` null: the whole photo, lines unchanged.
 */
export function ocrForTile(lines: readonly OcrLine[], tile: TileRect | null): OcrLine[] {
  if (!tile) return [...lines];
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return lines.flatMap((line) => {
    const [x, y, w, h] = line.box;
    const cx = x + w / 2;
    const cy = y + h / 2;
    if (cx < tile.x || cx >= tile.x + tile.width || cy < tile.y || cy >= tile.y + tile.height) {
      return [];
    }
    const left = Math.max(x, tile.x);
    const top = Math.max(y, tile.y);
    const right = Math.min(x + w, tile.x + tile.width);
    const bottom = Math.min(y + h, tile.y + tile.height);
    const box: OcrLine['box'] = [
      round((left - tile.x) / tile.width),
      round((top - tile.y) / tile.height),
      round((right - left) / tile.width),
      round((bottom - top) / tile.height),
    ];
    return [{ ...line, box }];
  });
}
