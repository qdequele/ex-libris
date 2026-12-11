/**
 * The prompt of the vision model (brief, section 6). One image per call: a tile of a shelf photo,
 * a whole photo, or a photo-search picture. The answer must be JSON only, validated by
 * `VisionOutputSchema` (packages/shared/src/scan.ts).
 */
export const VISION_PROMPT_VERSION = '2026-12-11';

export const VISION_SYSTEM_PROMPT = `You catalogue home libraries from photos. You read book spines and covers exactly as printed and never guess a book that is not visible. You answer with JSON only.`;

export function visionUserPrompt(kind: 'shelf' | 'search'): string {
  const scope =
    kind === 'shelf'
      ? `The image is a photo of a bookshelf, or a part of one (a tile cut from a larger photo: books may be cut at its edges).`
      : `The image shows one or a few books, held in hand or on a shelf, spine or cover visible.`;
  return `${scope}

List every book whose spine or cover is visible, from left to right, then top to bottom.

For each book:
- "title": the title exactly as printed (keep the language, accents and volume numbers such as "T.2" or "Tome 3"). If the text is only partly readable, give what you can read. If nothing is readable, null. Do not translate, do not complete from memory.
- "author": the author name as printed, or null if no author is printed or readable.
- "confidence": 0 to 1, how sure you are of the title you read (1 = sharp and complete).
- "bbox": [x, y, width, height] of the spine or cover in fractions (0 to 1) of this image, origin at the top left.
- "notes": null, or a few words when useful ("cut at the image edge", "text vertical, blurred", "series name only", "box set").

Include books whose text you cannot read (title null), so that they can be counted. Do not list objects that are not books (boxes, magazines in a pile count only if their title is visible). Do not repeat a book.

Answer with this JSON object and nothing else:
{"books": [{"title": string | null, "author": string | null, "confidence": number, "bbox": [number, number, number, number], "notes": string | null}]}
If there is no book, answer {"books": []}.`;
}
