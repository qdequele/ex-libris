import { readdir, readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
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
      /** Optional: the Open Library work, when known, for an exact check. */
      workId: z
        .string()
        .regex(/^OL\d+W$/)
        .optional(),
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

/** Photos of a directory that have an annotation; throws with a clear message when none. */
export async function loadAnnotatedPhotos(dir: string): Promise<AnnotatedPhoto[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    throw new Error(`Directory not found: ${dir}`);
  }
  const photos: AnnotatedPhoto[] = [];
  for (const entry of entries.sort()) {
    const extension = extname(entry).toLowerCase();
    if (!IMAGE_EXTENSIONS.has(extension)) continue;
    const name = basename(entry, extname(entry));
    const jsonPath = join(dir, `${name}.json`);
    let raw: string;
    try {
      raw = await readFile(jsonPath, 'utf8');
    } catch {
      console.warn(`skipped ${entry}: no ${name}.json`);
      continue;
    }
    const parsed = AnnotationSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      throw new Error(
        `${name}.json: ${parsed.error.issues[0]?.path.join('.')} ${parsed.error.issues[0]?.message}`,
      );
    }
    photos.push({ name, imagePath: join(dir, entry), annotation: parsed.data });
  }
  if (photos.length === 0) {
    throw new Error(
      `No annotated photo in ${dir} (expected <name>.jpg + <name>.json, see README.md)`,
    );
  }
  return photos;
}
