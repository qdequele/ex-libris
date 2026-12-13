import { z } from 'zod';
import { isThemaCode, MAX_THEMA_CODES } from './thema.ts';

/**
 * Meilisearch index holding the world catalogue: one document per edition with an ISBN, one per
 * work without any. Every index of the app carries the `exlibris_` prefix: the instance is shared
 * with other projects.
 */
export const BOOKS_INDEX = 'exlibris_editions';

/** Primary key of `BOOKS_INDEX`: `id` is the work, shared by all the editions of a work. */
export const BOOKS_PRIMARY_KEY = 'key';

/**
 * Search parameter keeping one hit per work: the best-ranked edition, `edition_score` breaking
 * ties (French editions first). Needs `id` in the index's filterable attributes.
 */
export const BOOKS_DISTINCT = 'id';

/**
 * A work of the catalogue: Open Library's id (`OL45883W`), or `BNF` + 16 hexadecimal digits + `W`
 * for a work only the BnF describes (`BNF0123456789abcdefW`, derived from its title and author by
 * the ingestion). Same rule as the database (`private.is_catalogue_work_id`).
 */
export const WORK_ID_REGEX = /^(OL\d+W|BNF[0-9a-f]{16}W)$/;

/** Key of a catalogue document: see `BookDocSchema.key`. */
export const BOOK_KEY_REGEX = /^(OL\d+[MW]|BNFcb[0-9a-z]+)$/;

/**
 * An edition in the catalogue index. This is the contract between the ingestion script, the
 * Edge Functions and the app: change it here first.
 */
export const BookDocSchema = z.object({
  /**
   * Document key: the edition id (`OL123M`), the work id for a work without editions, or `BNF` +
   * the ARK name of a BnF record (`BNFcb34567890x`) for an edition Open Library does not have.
   */
  key: z.string().regex(BOOK_KEY_REGEX),
  /** The work (`WORK_ID_REGEX`), e.g. `OL45883W`. Reads and reviews attach to it. */
  id: z.string().regex(WORK_ID_REGEX),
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
  /**
   * The work's categories: Thema codes (`thema.ts`), most telling first, derived from the three
   * fields below. Empty when the sources say nothing. Documents indexed before the classification
   * have none of these fields.
   */
  thema: z.array(z.string().refine(isThemaCode)).max(MAX_THEMA_CODES).default([]),
  /** The work's Dewey number as `normalizeDewey` writes it: `843.914`, `FIC`. */
  dewey: z.string().nullable().default(null),
  /** Class and number of the work's Library of Congress call number: `PQ2603`. */
  lcc: z.string().nullable().default(null),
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
