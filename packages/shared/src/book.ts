import { z } from 'zod';

/**
 * Meilisearch index holding the world catalogue: one document per edition with an ISBN, one per
 * work without any. Every index of the app carries the `exlibris_` prefix: the instance is shared
 * with other projects.
 */
export const BOOKS_INDEX = 'exlibris_editions';

/** The previous catalogue index (one document per work), kept until every client has moved. */
export const LEGACY_BOOKS_INDEX = 'exlibris_books';

/** Primary key of `BOOKS_INDEX`: `id` is the work, shared by all the editions of a work. */
export const BOOKS_PRIMARY_KEY = 'key';

/**
 * Search parameter keeping one hit per work: the best-ranked edition, `edition_score` breaking
 * ties (French editions first). Needs `id` in the index's filterable attributes.
 */
export const BOOKS_DISTINCT = 'id';

/**
 * An edition in the catalogue index. This is the contract between the ingestion script, the
 * Edge Functions and the app: change it here first.
 */
export const BookDocSchema = z.object({
  /** Document key: the edition id (`OL123M`), or the work id for a work without editions. */
  key: z.string().regex(/^OL\d+[MW]$/),
  /** Open Library work id, e.g. `OL45883W`. Reads and reviews attach to it. */
  id: z.string().regex(/^OL\d+W$/),
  edition_id: z
    .string()
    .regex(/^OL\d+M$/)
    .nullable(),
  /** The edition's own title (« Harry Potter à l'école des sorciers »), else the work's. */
  title: z.string().min(1),
  subtitle: z.string().nullable(),
  /** The work's authors. */
  authors: z.array(z.string()),
  first_publish_year: z.number().int().nullable(),
  /** Year of this edition. */
  publish_year: z.number().int().nullable(),
  /** MARC language codes of the edition, e.g. `fre`, `eng`. */
  languages: z.array(z.string()),
  /** ISBN-13 of the edition (ISBN-10 are converted), digits only. Empty for most old books. */
  isbns: z.array(z.string()),
  publisher: z.string().nullable(),
  /** Editions of the work. */
  editions_count: z.number().int().nonnegative(),
  cover_id: z.number().int().positive().nullable(),
  /** Ranks the editions of one work, right after popularity: French, cover, known publisher, recent. */
  edition_score: z.number().int().nonnegative(),
  /** 0..1, derived from the work's `editions_count`. Ranked right after typos. */
  popularity: z.number().min(0).max(1),
});

export type BookDoc = z.infer<typeof BookDocSchema>;

/** Fields the app needs to render a search result and add the edition. */
export const BOOK_HIT_ATTRIBUTES = [
  'id',
  'edition_id',
  'title',
  'subtitle',
  'authors',
  'first_publish_year',
  'publish_year',
  'publisher',
  'isbns',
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
}).extend({
  // Optional: hits of the previous index, and older app builds, have no edition.
  edition_id: BookDocSchema.shape.edition_id.default(null),
  publish_year: BookDocSchema.shape.publish_year.default(null),
  publisher: BookDocSchema.shape.publisher.default(null),
  isbns: BookDocSchema.shape.isbns.default([]),
});

export type BookHit = z.infer<typeof BookHitSchema>;

export type CoverSize = 'S' | 'M' | 'L';

/** Open Library cover URL, or `null` when the edition has no cover. */
export function coverUrl(coverId: number | null | undefined, size: CoverSize = 'M'): string | null {
  if (coverId == null || coverId <= 0) return null;
  return `https://covers.openlibrary.org/b/id/${coverId}-${size}.jpg`;
}
