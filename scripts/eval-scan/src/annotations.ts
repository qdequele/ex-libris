import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { WORK_ID_REGEX } from '@exlibris/shared';
import { z } from 'zod';

/**
 * Annotation of one shelf photo (`<name>.json` next to `<name>.jpg`): the books really on it.
 * See README.md.
 */
export const AnnotationSchema = z.object({
  books: z.array(
    z.object({
      title: z.string().min(1),
      author: z.string().min(1).nullable().optional(),
      /** Other titles of the same book (original title, translation), as the catalogue may hold it. */
      otherTitles: z.array(z.string().min(1)).optional(),
      /** Optional: the catalogue work, when known, for an exact check. */
      workId: z.string().regex(WORK_ID_REGEX).optional(),
    }),
  ),
  /** Free text: lighting, angle, shelf type… */
  notes: z.string().optional(),
});
export type Annotation = z.infer<typeof AnnotationSchema>;
export type AnnotatedBook = Annotation['books'][number];

export interface AnnotatedPhoto {
  name: string;
  imagePath: string;
  annotation: Annotation;
}

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.heic']);
/** Kept first when a photo exists in several formats (sharp may not decode HEIC). */
const IMAGE_PREFERENCE = ['.jpg', '.jpeg', '.png', '.heic'];

/** A photo of the directory, with its annotation when it has one. */
export interface ShelfPhoto {
  name: string;
  imagePath: string;
  annotation: Annotation | null;
}

/** Every photo of a directory; a malformed annotation throws with its file name. */
export async function listPhotos(dir: string): Promise<ShelfPhoto[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    throw new Error(`Directory not found: ${dir}`);
  }
  // One file per photo: the iPhone export often leaves a JPEG next to the HEIC, same name.
  const byName = new Map<string, string>();
  for (const entry of entries.sort()) {
    const extension = extname(entry).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(extension)) continue;
    const name = basename(entry, extname(entry));
    const kept = byName.get(name);
    if (
      !kept ||
      IMAGE_PREFERENCE.indexOf(extension) < IMAGE_PREFERENCE.indexOf(extname(kept).toLowerCase())
    ) {
      byName.set(name, entry);
    }
  }
  const photos: ShelfPhoto[] = [];
  for (const [name, entry] of [...byName].sort(([a], [b]) => a.localeCompare(b))) {
    let raw: string | null = null;
    try {
      raw = await readFile(join(dir, `${name}.json`), 'utf8');
    } catch {
      raw = null;
    }
    let annotation: Annotation | null = null;
    if (raw !== null) {
      const parsed = AnnotationSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        throw new Error(
          `${name}.json: ${parsed.error.issues[0]?.path.join('.')} ${parsed.error.issues[0]?.message}`,
        );
      }
      annotation = parsed.data;
    }
    photos.push({ name, imagePath: join(dir, entry), annotation });
  }
  return photos;
}

/** Photos of a directory that have an annotation; throws with a clear message when none. */
export async function loadAnnotatedPhotos(dir: string): Promise<AnnotatedPhoto[]> {
  const photos: AnnotatedPhoto[] = [];
  for (const photo of await listPhotos(dir)) {
    if (photo.annotation) photos.push({ ...photo, annotation: photo.annotation });
    else console.warn(`skipped ${photo.name}: no ${photo.name}.json`);
  }
  if (photos.length === 0) {
    throw new Error(
      `No annotated photo in ${dir} (expected <name>.jpg + <name>.json, see README.md)`,
    );
  }
  return photos;
}

export type Split = 'train' | 'holdout';

/**
 * Tuning set or held-out set. Fixed by the photo's name (a third of the names, by hash), so a
 * photo never moves from one set to the other when photos are added.
 */
export function splitOf(name: string): Split {
  const first = createHash('sha256').update(name).digest()[0]!;
  return first % 3 === 0 ? 'holdout' : 'train';
}
