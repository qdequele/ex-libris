import { access, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Annotation, ShelfPhoto } from './annotations.ts';
import { detectPhoto, type RunContext } from './run.ts';

/** The model that drafts annotations: the strongest, since a person corrects its list. */
export const DRAFT_MODEL = 'anthropic/claude-opus-5-5';

export function draftPath(photo: ShelfPhoto): string {
  return join(dirname(photo.imagePath), `${photo.name}.draft.json`);
}

/**
 * The books a model reads on a photo, as an annotation to correct: `<name>.draft.json`, renamed
 * `<name>.json` once checked against the photo. Unreadable spines are counted in the notes, not
 * listed (an annotation lists books by title).
 */
export async function draftAnnotation(
  context: RunContext,
  photo: ShelfPhoto,
  force = false,
): Promise<{
  path: string;
  books: number;
  unreadable: number;
  skipped: boolean;
  error: string | null;
}> {
  const path = draftPath(photo);
  if (!force) {
    try {
      await access(path);
      return { path, books: 0, unreadable: 0, skipped: true, error: null };
    } catch {
      // No draft yet.
    }
  }
  const run = await detectPhoto(context, photo);
  if (run.error) return { path, books: 0, unreadable: 0, skipped: false, error: run.error };
  const readable = run.detections.filter((book) => book.title);
  const unreadable = run.detections.length - readable.length;
  const draft: Annotation = {
    books: readable.map((book) => ({ title: book.title!, author: book.author })),
    notes:
      `DRAFT by ${run.model ?? context.options.model} on ${new Date().toISOString().slice(0, 10)}` +
      `, ${unreadable} unreadable spine(s) not listed. Check every line against the photo, add the ` +
      `books it missed (unreadable ones included, as printed or described), remove the ones it ` +
      `invented, then rename this file ${photo.name}.json and replace this note.`,
  };
  await writeFile(path, `${JSON.stringify(draft, null, 2)}\n`);
  return { path, books: readable.length, unreadable, skipped: false, error: null };
}
