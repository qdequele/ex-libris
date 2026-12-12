import { z } from 'zod';

/**
 * Meilisearch index holding the world catalogue: one document per Open Library work.
 * Every index of the app carries the `exlibris_` prefix: the instance is shared with
 * other projects.
 */
export const BOOKS_INDEX = 'exlibris_books';

/**
 * A work in the catalogue index. This is the contract between the ingestion script,
 * the Edge Functions and the app: change it here first.
 */
export const BookDocSchema = z.object({
  /** Open Library work id, e.g. `OL45883W`. */
  id: z.string().regex(/^OL\d+W$/),
  title: z.string().min(1),
  subtitle: z.string().nullable(),
  authors: z.array(z.string()),
  first_publish_year: z.number().int().nullable(),
  /** MARC language codes of the known editions, e.g. `fre`, `eng`. */
  languages: z.array(z.string()),
  /** ISBN-13 of the known editions (ISBN-10 are converted), digits only. */
  isbns: z.array(z.string()),
  editions_count: z.number().int().nonnegative(),
  cover_id: z.number().int().positive().nullable(),
  subjects: z.array(z.string()),
  /**
   * Other titles of the work's editions, every language (« Harry Potter à l'école des sorciers »
   * for "Harry Potter and the Philosopher's Stone"). Searchable, never displayed. Empty when
   * unknown (documents added by isbn-lookup before this field).
   */
  edition_titles: z.array(z.string()).default([]),
  /** 0..1, derived from `editions_count`. Ranked right after typos. */
  popularity: z.number().min(0).max(1),
});

export type BookDoc = z.infer<typeof BookDocSchema>;

/** Fields the app needs to render a search result. */
export const BOOK_HIT_ATTRIBUTES = [
  'id',
  'title',
  'subtitle',
  'authors',
  'first_publish_year',
  'editions_count',
  'cover_id',
] as const satisfies readonly (keyof BookDoc)[];

export const BookHitSchema = BookDocSchema.pick({
  id: true,
  title: true,
  subtitle: true,
  authors: true,
  first_publish_year: true,
  editions_count: true,
  cover_id: true,
});

export type BookHit = z.infer<typeof BookHitSchema>;

export type CoverSize = 'S' | 'M' | 'L';

/** Open Library cover URL, or `null` when the work has no cover. */
export function coverUrl(coverId: number | null | undefined, size: CoverSize = 'M'): string | null {
  if (coverId == null || coverId <= 0) return null;
  return `https://covers.openlibrary.org/b/id/${coverId}-${size}.jpg`;
}
