import { BOOK_HIT_ATTRIBUTES, BOOKS_INDEX, BookHitSchema, type BookHit } from '@exlibris/shared';
import { Meilisearch, MeilisearchApiError, MeilisearchRequestError } from 'meilisearch';
import { z } from 'zod';

import { env } from './env';

const client = new Meilisearch({
  host: env.EXPO_PUBLIC_MEILI_URL,
  apiKey: env.EXPO_PUBLIC_MEILI_SEARCH_KEY,
  timeout: 10_000,
});

const booksIndex = client.index(BOOKS_INDEX);

const BookHitsSchema = z.array(BookHitSchema);

export const SEARCH_PAGE_SIZE = 20;

/** Search the world catalogue. `signal` cancels the HTTP request when the query changes. */
export async function searchBooks(query: string, signal?: AbortSignal): Promise<BookHit[]> {
  const response = await booksIndex.search(
    query,
    { attributesToRetrieve: [...BOOK_HIT_ATTRIBUTES], limit: SEARCH_PAGE_SIZE },
    { signal },
  );
  return BookHitsSchema.parse(response.hits);
}

export type SearchErrorKind = 'unreachable' | 'unauthorized' | 'unknown';

export function searchErrorKind(error: unknown): SearchErrorKind {
  if (error instanceof MeilisearchApiError) {
    const status = error.response.status;
    return status === 401 || status === 403 ? 'unauthorized' : 'unknown';
  }
  if (error instanceof MeilisearchRequestError) return 'unreachable';
  return 'unknown';
}

/** Network failures are worth one retry; a rejected key or a malformed hit is not. */
export function isRetryableSearchError(error: unknown): boolean {
  return searchErrorKind(error) === 'unreachable';
}
