import { normalizeIsbn } from './isbn.ts';

/**
 * Cover cache: catalogue covers are copied, the first time someone needs them, into the public
 * Storage bucket `catalogue-covers`. The app asks the bucket first (no function call once a cover
 * is there); on a miss it asks the `cover` Edge Function, which fetches the image from a source,
 * stores it and returns it.
 */
export const CATALOGUE_COVERS_BUCKET = 'catalogue-covers';

/** Sizes the cache holds: list thumbnails (M) and book pages (L). */
export const CACHED_COVER_SIZES = ['M', 'L'] as const;
export type CachedCoverSize = (typeof CACHED_COVER_SIZES)[number];

/** What identifies a cover image: an Open Library cover id, or an ISBN-13. */
export type CoverRef = { kind: 'id'; value: number } | { kind: 'isbn'; value: string };

/** Largest Open Library cover id accepted (ids are below 20 million in 2026). */
const MAX_COVER_ID = 1_000_000_000;

const OPEN_LIBRARY_COVER = /^https:\/\/covers\.openlibrary\.org\/b\/id\/(\d+)-[SML]\.jpg$/;

export function coverRefFromId(id: number | null | undefined): CoverRef | null {
  return id != null && Number.isInteger(id) && id > 0 && id <= MAX_COVER_ID
    ? { kind: 'id', value: id }
    : null;
}

export function coverRefFromIsbn(isbn: string | null | undefined): CoverRef | null {
  const value = isbn ? normalizeIsbn(isbn) : null;
  return value ? { kind: 'isbn', value } : null;
}

/** The Open Library cover id of a cover URL saved on a copy, loan or review. */
export function coverRefFromUrl(url: string | null | undefined): CoverRef | null {
  const match = url ? OPEN_LIBRARY_COVER.exec(url) : null;
  return match ? coverRefFromId(Number(match[1])) : null;
}

/** The cover of a book: its cover id or saved Open Library URL first, else its ISBN. */
export function coverRef(book: {
  coverId?: number | null;
  uri?: string | null;
  isbn?: string | null;
}): CoverRef | null {
  return coverRefFromId(book.coverId) ?? coverRefFromUrl(book.uri) ?? coverRefFromIsbn(book.isbn);
}

/** Object path in the bucket: `id/12345-M.jpg`, `isbn/9782070612758-L.jpg`. */
export function cachedCoverPath(ref: CoverRef, size: CachedCoverSize): string {
  return `${ref.kind}/${ref.value}-${size}.jpg`;
}

function base(supabaseUrl: string): string {
  return supabaseUrl.replace(/\/+$/, '');
}

/** Public URL of a cached cover (404 until it is cached). */
export function cachedCoverUrl(supabaseUrl: string, ref: CoverRef, size: CachedCoverSize): string {
  return `${base(supabaseUrl)}/storage/v1/object/public/${CATALOGUE_COVERS_BUCKET}/${cachedCoverPath(ref, size)}`;
}

/** URL of the `cover` function: fills the cache and returns the image, or 404. */
export function coverFillUrl(supabaseUrl: string, ref: CoverRef, size: CachedCoverSize): string {
  return `${base(supabaseUrl)}/functions/v1/cover/${ref.kind}/${ref.value}/${size}`;
}

/** Parses the end of a `cover` function path (`…/cover/id/12345/M`). */
export function parseCoverFillPath(
  pathname: string,
): { ref: CoverRef; size: CachedCoverSize } | null {
  const match = /\/(id|isbn)\/([0-9X]{1,13})\/(M|L)\/?$/.exec(pathname);
  if (!match) return null;
  const [, kind, value, size] = match as unknown as [string, 'id' | 'isbn', string, 'M' | 'L'];
  const ref =
    kind === 'id'
      ? /^\d+$/.test(value)
        ? coverRefFromId(Number(value))
        : null
      : normalizeIsbn(value) === value
        ? coverRefFromIsbn(value)
        : null;
  return ref ? { ref, size } : null;
}
