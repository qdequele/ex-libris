import {
  BOOK_HIT_ATTRIBUTES,
  BOOKS_DISTINCT,
  BOOKS_INDEX,
  BookHitSchema,
  normalizeIsbn,
  type BookHit,
} from '@exlibris/shared';
import { MeilisearchApiError, MeilisearchRequestError } from 'meilisearch';
import { z } from 'zod';

import { FunctionCallError } from './functions';
import { withSearchClient } from './search';

const BookHitsSchema = z.array(BookHitSchema);

export const SEARCH_PAGE_SIZE = 20;

/**
 * The index ranks popularity last, after exact matches, which suits the shelf-scan matching
 * (a generic spine such as "Mémoires" stays ambiguous). For a typed search the famous work must
 * come first: "petit prince" or "tintin" should not open on obscure duplicates titled exactly so.
 * A search-time sort applies at the `sort` rule, after attributeRank and before exactness.
 */
export const CATALOGUE_SEARCH_SORT = ['popularity:desc'];

/**
 * The search parameters for a typed query. ISBNs are not searchable text in the catalogue: a
 * query that is a valid ISBN (10 or 13, hyphens allowed) becomes an exact filter on `isbns`.
 */
export function catalogueSearchParams(query: string): { q: string; filter?: string } {
  const isbn = normalizeIsbn(query);
  return isbn ? { q: '', filter: `isbns = ${JSON.stringify(isbn)}` } : { q: query };
}

/** Search the world catalogue, one edition per work. `signal` cancels the request when the query changes. */
export async function searchBooks(query: string, signal?: AbortSignal): Promise<BookHit[]> {
  const { q, filter } = catalogueSearchParams(query);
  return withSearchClient(async (client) => {
    const response = await client.index(BOOKS_INDEX).search(
      q,
      {
        attributesToRetrieve: [...BOOK_HIT_ATTRIBUTES],
        limit: SEARCH_PAGE_SIZE,
        sort: CATALOGUE_SEARCH_SORT,
        // One hit per work: the edition that matches best (« Harry Potter à l'école des
        // sorciers » for a French query), French editions first when they tie.
        distinct: BOOKS_DISTINCT,
        ...(filter ? { filter } : {}),
      },
      { signal },
    );
    return BookHitsSchema.parse(response.hits);
  });
}

export type SearchErrorKind = 'unreachable' | 'unavailable' | 'unauthorized' | 'unknown';

export function searchErrorKind(error: unknown): SearchErrorKind {
  if (error instanceof MeilisearchApiError) {
    const status = error.response.status;
    return status === 401 || status === 403 ? 'unauthorized' : 'unknown';
  }
  if (error instanceof MeilisearchRequestError) return 'unreachable';
  // The token could not be obtained: the search service is down, not the network.
  if (error instanceof FunctionCallError) {
    return error.code === 'unreachable' ? 'unreachable' : 'unavailable';
  }
  return 'unknown';
}

/** Network failures are worth one retry; a rejected key or a malformed hit is not. */
export function isRetryableSearchError(error: unknown): boolean {
  return searchErrorKind(error) === 'unreachable';
}
