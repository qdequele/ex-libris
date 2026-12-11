import {
  BOOK_HIT_ATTRIBUTES,
  BOOKS_INDEX,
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
const MAX_SUBJECTS = 30;
const MAX_AUTHORS = 10;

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
}

interface OlWork {
  key?: string;
  title?: string;
  subtitle?: string;
  authors?: { author?: { key?: string } }[];
  covers?: number[];
  subjects?: string[];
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

function lastPathSegment(key: string | undefined, pattern: RegExp): string | null {
  const id = key?.split('/').pop();
  return id && pattern.test(id) ? id : null;
}

export function yearOf(date: string | undefined): number | null {
  const match = date ? /\b(\d{4})\b/.exec(date) : null;
  return match ? Number(match[1]) : null;
}

function firstCover(...lists: (number[] | undefined)[]): number | null {
  for (const list of lists) {
    const id = list?.find((value) => Number.isInteger(value) && value > 0);
    if (id !== undefined) return id;
  }
  return null;
}

function unique(values: Iterable<string>): string[] {
  return [...new Set(values)];
}

export function metadataFromHit(hit: BookHit): BookMetadata {
  return {
    title: hit.title,
    subtitle: hit.subtitle,
    authors: hit.authors,
    coverUrl: coverUrl(hit.cover_id),
    publishedYear: hit.first_publish_year,
  };
}

export function toHit(doc: BookDoc): BookHit {
  return BookHitSchema.parse(doc);
}

/** Builds a catalogue document from an Open Library edition, its work and its authors. */
export function buildBookDoc(
  isbn: string,
  workId: string,
  edition: OlEdition,
  work: OlWork | null,
  authors: string[],
): BookDoc {
  const isbns = unique(
    [isbn, ...(edition.isbn_13 ?? []), ...(edition.isbn_10 ?? [])]
      .map((value) => normalizeIsbn(value))
      .filter((value): value is string => value !== null),
  );
  return BookDocSchema.parse({
    id: workId,
    title: (work?.title ?? edition.title ?? '').trim() || isbn,
    subtitle: work?.subtitle ?? edition.subtitle ?? null,
    authors,
    first_publish_year: yearOf(work?.first_publish_date) ?? yearOf(edition.publish_date),
    languages: unique(
      (edition.languages ?? [])
        .map((language) => language.key?.split('/').pop())
        .filter((code): code is string => !!code),
    ),
    isbns,
    // Unknown outside the dumps: the next full ingestion computes the real values.
    editions_count: 1,
    cover_id: firstCover(work?.covers, edition.covers),
    subjects: (work?.subjects ?? []).slice(0, MAX_SUBJECTS),
    popularity: 0,
  });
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
    keys.slice(0, MAX_AUTHORS).map(async (key) => {
      const author = await getJson<{ name?: string; personal_name?: string }>(
        deps,
        `${deps.openLibraryUrl}${key}.json`,
        timeoutMs,
        'Open Library author',
      );
      return (author?.name ?? author?.personal_name ?? '').trim();
    }),
  );
  return unique(names.filter((name) => name !== ''));
}

/** Adds the work to the catalogue index, or adds the ISBNs to the existing document. */
async function upsertWork(deps: LookupDeps, doc: BookDoc): Promise<BookDoc> {
  const existing = await deps.meili.getDocument<unknown>(BOOKS_INDEX, doc.id);
  const parsed = existing ? BookDocSchema.safeParse(existing) : null;
  if (parsed?.success) {
    const isbns = unique([...parsed.data.isbns, ...doc.isbns]);
    if (isbns.length !== parsed.data.isbns.length) {
      await deps.meili.updateDocuments(BOOKS_INDEX, [{ id: doc.id, isbns }]);
    }
    return { ...parsed.data, isbns };
  }
  await deps.meili.addDocuments(BOOKS_INDEX, [doc]);
  return doc;
}

async function fromOpenLibrary(
  deps: LookupDeps,
  isbn: string,
  edition: OlEdition,
  timeoutMs: number,
): Promise<BookDoc | null> {
  const workId = lastPathSegment(edition.works?.[0]?.key, /^OL\d+W$/);
  if (!workId) return null;
  const work = await getJson<OlWork>(
    deps,
    `${deps.openLibraryUrl}/works/${workId}.json`,
    timeoutMs,
    'Open Library work',
  );
  const authorKeys = unique(
    [
      ...(work?.authors ?? []).map((entry) => entry.author?.key),
      ...(edition.authors ?? []).map((entry) => entry.key),
    ].filter((key): key is string => !!key && /^\/authors\/OL\d+A$/.test(key)),
  );
  const authors = await fetchAuthors(deps, authorKeys, timeoutMs);
  return buildBookDoc(isbn, workId, edition, work, authors);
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
  const title = info?.title?.trim();
  if (!info || !title) return null;
  const thumbnail = info.imageLinks?.thumbnail ?? info.imageLinks?.smallThumbnail ?? null;
  return {
    title,
    subtitle: info.subtitle?.trim() || null,
    authors: (info.authors ?? []).map((author) => author.trim()).filter(Boolean),
    coverUrl: thumbnail ? thumbnail.replace(/^http:\/\//, 'https://') : null,
    publishedYear: yearOf(info.publishedDate),
  };
}

// ---------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------

/**
 * 1. The catalogue index (`isbns = "<isbn>"`).
 * 2. Otherwise Open Library: edition, work, authors; the work is added to the index (or the ISBN
 *    to the existing work) so the next lookup is served by the index.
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
    return { isbn, source: 'index', book: hit, editionId, metadata: metadataFromHit(hit) };
  }

  if (edition) {
    const doc = await fromOpenLibrary(deps, isbn, edition, timeouts.work);
    if (doc) {
      let stored = doc;
      try {
        stored = await upsertWork(deps, doc);
      } catch (error) {
        // The answer is still useful without the index write; the next lookup retries it.
        console.error(
          `Could not add ${doc.id} to ${BOOKS_INDEX}: ${error instanceof Error ? error.message : error}`,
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
