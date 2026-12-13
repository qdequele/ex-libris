import {
  BOOK_HIT_ATTRIBUTES,
  BOOKS_INDEX,
  BOOKS_PRIMARY_KEY,
  BookDocSchema,
  BookHitSchema,
  coverUrl,
  normalizeIsbn,
  type BookDoc,
  type BookHit,
  type BookMetadata,
  type IsbnLookupResponse,
} from '@exlibris/shared';
import { HttpError } from '../_shared/errors.ts';
import { fetchWithTimeout } from '../_shared/http.ts';
import type { MeiliClient } from '../_shared/meili.ts';

export interface LookupDeps {
  meili: MeiliClient;
  fetch: typeof fetch;
  /** Default https://openlibrary.org (`OPENLIBRARY_URL`, overridable for tests). */
  openLibraryUrl: string;
  /** Default https://www.googleapis.com/books/v1 (`GOOGLE_BOOKS_URL`). */
  googleBooksUrl: string;
  /** Optional `GOOGLE_BOOKS_API_KEY` (higher quota). */
  googleBooksApiKey?: string;
  timeouts?: Partial<typeof DEFAULT_TIMEOUTS>;
}

export const DEFAULT_TIMEOUTS = {
  /** The edition lookup runs on every call, including index hits: keep it short. */
  edition: 2500,
  /** Work and authors, only when the ISBN is not in the index. */
  work: 4000,
  googleBooks: 4000,
};

const USER_AGENT = 'ExLibris/0.1 (book catalogue app)';

/**
 * Open Library is publicly editable: what it returns enters the shared catalogue, so every value
 * is bounded before it is written (and the whole document validated with BookDocSchema).
 */
export const LIMITS = {
  title: 500,
  subtitle: 500,
  authors: 10,
  authorName: 200,
  languages: 10,
  publisher: 200,
  /** ISBNs of one edition: a lookup does not add more once an edition holds this many. */
  isbns: 20,
} as const;

// ---------------------------------------------------------------------------------------------
// Open Library and Google Books payloads (only the fields used)
// ---------------------------------------------------------------------------------------------

interface OlEdition {
  key?: string;
  title?: string;
  subtitle?: string;
  works?: { key?: string }[];
  authors?: { key?: string }[];
  covers?: number[];
  publish_date?: string;
  languages?: { key?: string }[];
  isbn_13?: string[];
  isbn_10?: string[];
  publishers?: string[];
}

interface OlWork {
  key?: string;
  title?: string;
  subtitle?: string;
  authors?: { author?: { key?: string } }[];
  covers?: number[];
  first_publish_date?: string;
}

interface GoogleVolumes {
  totalItems?: number;
  items?: {
    volumeInfo?: {
      title?: string;
      subtitle?: string;
      authors?: string[];
      publishedDate?: string;
      imageLinks?: { thumbnail?: string; smallThumbnail?: string };
    };
  }[];
}

/** An Open Library JSON resource, or null when absent (404) or unreachable. */
async function getJson<T>(
  deps: LookupDeps,
  url: string,
  timeoutMs: number,
  what: string,
): Promise<T | null> {
  try {
    const response = await fetchWithTimeout(
      deps.fetch,
      url,
      { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT } },
      timeoutMs,
      what,
    );
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status !== 404) console.warn(`${what}: HTTP ${response.status}`);
      return null;
    }
    return (await response.json()) as T;
  } catch (error) {
    console.warn(error instanceof Error ? error.message : `${what}: failed`);
    return null;
  }
}

function lastPathSegment(key: unknown, pattern: RegExp): string | null {
  const id = typeof key === 'string' && key.length <= 100 ? key.split('/').pop() : undefined;
  return id && pattern.test(id) ? id : null;
}

export function yearOf(date: unknown): number | null {
  const match = typeof date === 'string' ? /\b(\d{4})\b/.exec(date.slice(0, 100)) : null;
  return match ? Number(match[1]) : null;
}

function firstCover(...lists: (number[] | undefined)[]): number | null {
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    const id = list.find((value) => Number.isSafeInteger(value) && value > 0);
    if (id !== undefined) return id;
  }
  return null;
}

function unique(values: Iterable<string>): string[] {
  return [...new Set(values)];
}

/** Trimmed, at most `max` characters (code points), or null when empty. */
export function clip(value: string | null | undefined, max: number): string | null {
  const trimmed = (value ?? '').trim();
  if (trimmed === '') return null;
  const chars = [...trimmed];
  return chars.length <= max ? trimmed : chars.slice(0, max).join('').trim();
}

/** Clipped, non-empty, distinct values, at most `maxItems`. */
function clipList(values: Iterable<unknown>, maxItems: number, maxLength: number): string[] {
  const out: string[] = [];
  for (const value of values) {
    if (out.length >= maxItems) break;
    const clipped = typeof value === 'string' ? clip(value, maxLength) : null;
    if (clipped !== null && !out.includes(clipped)) out.push(clipped);
  }
  return out;
}

export function metadataFromHit(hit: BookHit): BookMetadata {
  return {
    title: hit.title,
    subtitle: hit.subtitle,
    authors: hit.authors,
    coverUrl: coverUrl(hit.cover_id),
    publishedYear: hit.publish_year ?? hit.first_publish_year,
  };
}

export function toHit(doc: BookDoc): BookHit {
  return BookHitSchema.parse(doc);
}

/**
 * Mirrors `editionScoreSql` of the ingestion (French, cover, year), without the known-publisher
 * part: it needs the whole dump.
 */
export function editionScore(languages: string[], coverId: number | null, year: number | null) {
  return (languages.includes('fre') ? 1_000_000 : 0) + (coverId ? 100_000 : 0) + (year ?? 0);
}

/**
 * Builds a catalogue document from an Open Library edition, its work and its authors. Only the
 * requested ISBN is indexed: the other ISBNs an (editable) edition lists are not trusted. The
 * title is the edition's own (a translation keeps its title), else the work's. Strings and lists
 * are bounded; null when the result is not a valid BookDoc.
 */
export function buildBookDoc(
  isbn: string,
  workId: string,
  editionId: string | null,
  edition: OlEdition,
  work: OlWork | null,
  authors: string[],
): BookDoc | null {
  const editionTitle = clip(edition.title, LIMITS.title);
  const languages = clipList(
    (Array.isArray(edition.languages) ? edition.languages : [])
      .map((language) => language?.key?.split('/').pop())
      .filter((code): code is string => !!code && /^[a-z]{2,8}$/.test(code)),
    LIMITS.languages,
    8,
  );
  const coverId = firstCover(edition.covers, work?.covers);
  const publishYear = yearOf(edition.publish_date);
  const parsed = BookDocSchema.safeParse({
    key: editionId ?? workId,
    id: workId,
    edition_id: editionId,
    title: editionTitle ?? clip(work?.title, LIMITS.title) ?? isbn,
    subtitle: editionTitle
      ? clip(edition.subtitle, LIMITS.subtitle)
      : clip(work?.subtitle, LIMITS.subtitle),
    authors: clipList(authors, LIMITS.authors, LIMITS.authorName),
    first_publish_year: yearOf(work?.first_publish_date) ?? publishYear,
    publish_year: publishYear,
    publisher: clip(
      Array.isArray(edition.publishers) ? edition.publishers[0] : undefined,
      LIMITS.publisher,
    ),
    languages,
    isbns: [isbn],
    // Unknown outside the dumps: the next full ingestion computes the real values.
    editions_count: 1,
    cover_id: coverId,
    edition_score: editionScore(languages, coverId, publishYear),
    popularity: 0,
  });
  if (!parsed.success) {
    console.warn(`Open Library data for ${workId} does not make a valid catalogue document`);
    return null;
  }
  return parsed.data;
}

// ---------------------------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------------------------

async function findInIndex(deps: LookupDeps, isbn: string): Promise<BookHit | null> {
  const [hit] = await deps.meili.fetchDocuments<unknown>(BOOKS_INDEX, {
    filter: `isbns = ${JSON.stringify(isbn)}`,
    limit: 1,
    fields: BOOK_HIT_ATTRIBUTES,
  });
  if (hit === undefined) return null;
  const parsed = BookHitSchema.safeParse(hit);
  if (!parsed.success) {
    console.warn(`Catalogue document for ${isbn} does not match BookHitSchema`);
    return null;
  }
  return parsed.data;
}

async function fetchEdition(
  deps: LookupDeps,
  isbn: string,
  timeoutMs: number,
): Promise<OlEdition | null> {
  return getJson<OlEdition>(
    deps,
    `${deps.openLibraryUrl}/isbn/${isbn}.json`,
    timeoutMs,
    'Open Library edition',
  );
}

async function fetchAuthors(
  deps: LookupDeps,
  keys: string[],
  timeoutMs: number,
): Promise<string[]> {
  const names = await Promise.all(
    keys.slice(0, LIMITS.authors).map(async (key) => {
      const author = await getJson<{ name?: string; personal_name?: string }>(
        deps,
        `${deps.openLibraryUrl}${key}.json`,
        timeoutMs,
        'Open Library author',
      );
      const name = author?.name ?? author?.personal_name;
      return typeof name === 'string' ? (clip(name, LIMITS.authorName) ?? '') : '';
    }),
  );
  return unique(names.filter((name) => name !== ''));
}

/**
 * Adds the edition to the catalogue index when it is not there. For an edition already in the
 * catalogue, only the requested ISBN is appended to its `isbns`: none of its other fields is ever
 * replaced by external data. A document that does not parse is left untouched.
 */
async function upsertEdition(deps: LookupDeps, doc: BookDoc, isbn: string): Promise<BookDoc> {
  const existing = await deps.meili.getDocument<unknown>(BOOKS_INDEX, doc.key);
  if (existing === null) {
    await deps.meili.addDocuments(BOOKS_INDEX, [BookDocSchema.parse(doc)]);
    return doc;
  }
  const parsed = BookDocSchema.safeParse(existing);
  if (!parsed.success) {
    console.warn(`Catalogue document ${doc.key} does not match BookDocSchema: left untouched`);
    return doc;
  }
  const current = parsed.data;
  if (current.isbns.includes(isbn) || current.isbns.length >= LIMITS.isbns) return current;
  const updated = BookDocSchema.parse({ ...current, isbns: [...current.isbns, isbn] });
  await deps.meili.updateDocuments(BOOKS_INDEX, [
    { [BOOKS_PRIMARY_KEY]: updated.key, isbns: updated.isbns },
  ]);
  return updated;
}

async function fromOpenLibrary(
  deps: LookupDeps,
  isbn: string,
  editionId: string | null,
  edition: OlEdition,
  timeoutMs: number,
): Promise<BookDoc | null> {
  const workId = lastPathSegment(
    Array.isArray(edition.works) ? edition.works[0]?.key : undefined,
    /^OL\d{1,12}W$/,
  );
  if (!workId) return null;
  const work = await getJson<OlWork>(
    deps,
    `${deps.openLibraryUrl}/works/${workId}.json`,
    timeoutMs,
    'Open Library work',
  );
  const authorKeys = unique(
    [
      ...(Array.isArray(work?.authors) ? work.authors : []).map((entry) => entry?.author?.key),
      ...(Array.isArray(edition.authors) ? edition.authors : []).map((entry) => entry?.key),
    ].filter(
      (key): key is string => typeof key === 'string' && /^\/authors\/OL\d{1,12}A$/.test(key),
    ),
  );
  const authors = await fetchAuthors(deps, authorKeys, timeoutMs);
  return buildBookDoc(isbn, workId, editionId, edition, work, authors);
}

async function fromGoogleBooks(
  deps: LookupDeps,
  isbn: string,
  timeoutMs: number,
): Promise<BookMetadata | null> {
  const key = deps.googleBooksApiKey ? `&key=${encodeURIComponent(deps.googleBooksApiKey)}` : '';
  const volumes = await getJson<GoogleVolumes>(
    deps,
    `${deps.googleBooksUrl}/volumes?q=isbn:${isbn}&maxResults=1${key}`,
    timeoutMs,
    'Google Books',
  );
  const info = volumes?.items?.[0]?.volumeInfo;
  const title = typeof info?.title === 'string' ? clip(info.title, LIMITS.title) : null;
  if (!info || !title) return null;
  const thumbnail = info.imageLinks?.thumbnail ?? info.imageLinks?.smallThumbnail ?? null;
  return {
    title,
    subtitle: typeof info.subtitle === 'string' ? clip(info.subtitle, LIMITS.subtitle) : null,
    authors: clipList(
      Array.isArray(info.authors) ? info.authors : [],
      LIMITS.authors,
      LIMITS.authorName,
    ),
    coverUrl:
      typeof thumbnail === 'string' && thumbnail.length <= 2048
        ? thumbnail.replace(/^http:\/\//, 'https://')
        : null,
    publishedYear: yearOf(info.publishedDate),
  };
}

// ---------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------

/**
 * 1. The catalogue index (`isbns = "<isbn>"`): the edition itself, of an Open Library work or of
 *    a work only the BnF describes.
 * 2. Otherwise Open Library: edition, work, authors; the edition is added to the index (or the
 *    ISBN to the existing edition) so the next lookup is served by the index.
 * 3. Otherwise Google Books: metadata only. Without an Open Library work id the book cannot enter
 *    the catalogue; the app offers to save it as a custom book.
 * The Open Library edition id is resolved in parallel, best effort, whatever the source.
 */
export async function lookupIsbn(deps: LookupDeps, input: string): Promise<IsbnLookupResponse> {
  const isbn = normalizeIsbn(input);
  if (!isbn) throw new HttpError(400, 'invalid_isbn', 'Not a valid ISBN-10 or ISBN-13');
  const timeouts = { ...DEFAULT_TIMEOUTS, ...deps.timeouts };

  const editionPromise = fetchEdition(deps, isbn, timeouts.edition);
  const hit = await findInIndex(deps, isbn);
  const edition = await editionPromise;
  const editionId = lastPathSegment(edition?.key, /^OL\d+M$/);

  if (hit) {
    return {
      isbn,
      source: 'index',
      book: hit,
      editionId: hit.edition_id ?? editionId,
      metadata: metadataFromHit(hit),
    };
  }

  if (edition) {
    const doc = await fromOpenLibrary(deps, isbn, editionId, edition, timeouts.work);
    if (doc) {
      let stored = doc;
      try {
        stored = await upsertEdition(deps, doc, isbn);
      } catch (error) {
        // The answer is still useful without the index write; the next lookup retries it.
        console.error(
          `Could not add ${doc.key} to ${BOOKS_INDEX}: ${error instanceof Error ? error.message : error}`,
        );
      }
      const book = toHit(stored);
      return { isbn, source: 'openlibrary', book, editionId, metadata: metadataFromHit(book) };
    }
  }

  const google = await fromGoogleBooks(deps, isbn, timeouts.googleBooks);
  if (google) return { isbn, source: 'googlebooks', book: null, editionId, metadata: google };

  return { isbn, source: 'none', book: null, editionId, metadata: null };
}
