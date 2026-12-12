import { z } from 'zod';
import { BOOKS_INDEX, BookHitSchema, LEGACY_BOOKS_INDEX } from './book.ts';
import { LIBRARY_INDEX, OL_EDITION_ID_REGEX } from './library.ts';

/**
 * Contracts of the Supabase Edge Functions, shared by the functions (Deno) and the app.
 * Every function is called with `POST <SUPABASE_URL>/functions/v1/<name>` and the user's access
 * token as `Authorization: Bearer <token>` (supabase-js `functions.invoke` does this).
 */
export const FUNCTION_NAMES = {
  searchToken: 'search-token',
  isbnLookup: 'isbn-lookup',
  syncLibrary: 'sync-library',
  scanShelf: 'scan-shelf',
  photoSearch: 'photo-search',
  /** Service only (database trigger and pg_cron): pushes pending notifications through Expo. */
  notify: 'notify',
} as const;

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

export const FUNCTION_ERROR_CODES = [
  /** 401: missing, invalid or expired access token. */
  'unauthorized',
  /** 400: body is not JSON or does not match the request schema. */
  'invalid_request',
  /** 400: not a valid ISBN-10 or ISBN-13. */
  'invalid_isbn',
  /** 404: the scan photo does not exist or belongs to another household. */
  'not_found',
  /** 409: the scan session is completed or cancelled. */
  'session_closed',
  /** 400: photo-search image missing, unreadable or too large. */
  'invalid_image',
  /** 405 */
  'method_not_allowed',
  /** 502: Meilisearch, Postgres, Storage, a book API or the vision model failed. */
  'upstream_error',
  /** 500: an environment variable of the function is missing. */
  'misconfigured',
  /** 500 */
  'internal',
] as const;
export const FunctionErrorCodeSchema = z.enum(FUNCTION_ERROR_CODES);
export type FunctionErrorCode = z.infer<typeof FunctionErrorCodeSchema>;

/** Body of every non-2xx response of the functions. */
export const FunctionErrorSchema = z.object({
  error: z.object({
    code: FunctionErrorCodeSchema,
    message: z.string(),
  }),
});
export type FunctionError = z.infer<typeof FunctionErrorSchema>;

// ---------------------------------------------------------------------------------------------
// search-token
// ---------------------------------------------------------------------------------------------

/** No body (or `{}`). */
export const SearchTokenRequestSchema = z.object({}).strict();

/**
 * A Meilisearch tenant token: search `indexes.books` without restriction and `indexes.library`
 * restricted to the caller's households (`householdIds`). Valid for about an hour: request a new
 * one shortly before `expiresAt`, and after joining or leaving a household.
 */
export const SearchTokenResponseSchema = z.object({
  token: z.string().min(1),
  /** Meilisearch host the app must query with the token. */
  url: z.url(),
  /** ISO 8601. */
  expiresAt: z.iso.datetime(),
  indexes: z.object({
    /**
     * The previous work index. App builds before the edition catalogue require this exact value:
     * it stays until they are gone.
     */
    books: z.literal(LEGACY_BOOKS_INDEX),
    library: z.literal(LIBRARY_INDEX),
    /** The catalogue (`BOOKS_INDEX`). */
    editions: z.literal(BOOKS_INDEX),
  }),
  householdIds: z.array(z.uuid()),
});
export type SearchTokenResponse = z.infer<typeof SearchTokenResponseSchema>;

// ---------------------------------------------------------------------------------------------
// isbn-lookup
// ---------------------------------------------------------------------------------------------

/** Any ISBN-10 or ISBN-13, with or without separators (normalised with `normalizeIsbn`). */
export const IsbnLookupRequestSchema = z.object({
  isbn: z.string().min(1).max(32),
});
export type IsbnLookupRequest = z.infer<typeof IsbnLookupRequestSchema>;

export const ISBN_LOOKUP_SOURCES = ['index', 'openlibrary', 'googlebooks', 'none'] as const;
export const IsbnLookupSourceSchema = z.enum(ISBN_LOOKUP_SOURCES);
export type IsbnLookupSource = z.infer<typeof IsbnLookupSourceSchema>;

/** What the app needs to pre-fill a copy (catalogue snapshot or custom book). */
export const BookMetadataSchema = z.object({
  title: z.string().min(1),
  subtitle: z.string().nullable(),
  authors: z.array(z.string()),
  coverUrl: z.string().nullable(),
  publishedYear: z.number().int().nullable(),
});
export type BookMetadata = z.infer<typeof BookMetadataSchema>;

/**
 * - `book`: the catalogue work (`exlibris_books` hit) when the ISBN belongs to an Open Library
 *   work. Add it with `add_copy(p_ol_work_id => book.id, …)`. A work found outside the index has
 *   been added to it, so the next lookup is served by the index.
 * - `metadata`: set whenever something was found, including a Google Books result that maps to
 *   no Open Library work (`book` null): offer to add it as a custom book.
 * - `editionId`: Open Library edition of this ISBN (best effort), for `add_copy(p_ol_edition_id)`.
 * - `source`: where the book was found; `none` means nothing anywhere.
 */
export const IsbnLookupResponseSchema = z.object({
  /** Normalised ISBN-13. */
  isbn: z.string().regex(/^97[89]\d{10}$/),
  source: IsbnLookupSourceSchema,
  book: BookHitSchema.nullable(),
  editionId: z.string().regex(OL_EDITION_ID_REGEX).nullable(),
  metadata: BookMetadataSchema.nullable(),
});
export type IsbnLookupResponse = z.infer<typeof IsbnLookupResponseSchema>;

// ---------------------------------------------------------------------------------------------
// sync-library
// ---------------------------------------------------------------------------------------------

export const SyncLibraryRequestSchema = z.object({
  /**
   * Default true for a user: return once the changes of the caller's households are in the
   * index (or after about 10 s, `timedOut`). False: drain once and return.
   */
  wait: z.boolean().optional(),
  /** Set by the database trigger; ignored for users. */
  source: z.literal('trigger').optional(),
});
export type SyncLibraryRequest = z.infer<typeof SyncLibraryRequestSchema>;

export const SyncLibraryResponseSchema = z.object({
  /** Documents added or replaced by this call. */
  upserted: z.number().int().nonnegative(),
  /** Documents deleted by this call. */
  deleted: z.number().int().nonnegative(),
  /** Outbox rows still waiting (the caller's households for a user call, all for the trigger). */
  pending: z.number().int().nonnegative(),
  /** True when `wait` gave up before `pending` reached 0. */
  timedOut: z.boolean(),
});
export type SyncLibraryResponse = z.infer<typeof SyncLibraryResponseSchema>;
