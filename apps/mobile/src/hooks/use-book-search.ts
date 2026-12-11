import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { isRetryableSearchError, searchBooks } from '@/lib/catalogue';
import { queryKeys } from '@/lib/query-client';

import { useDebouncedValue } from './use-debounced-value';

const DEBOUNCE_MS = 150;

/**
 * Search-as-you-type on the catalogue. The previous results stay on screen while the
 * next query loads, and the request of an outdated query is aborted.
 */
export function useBookSearch(input: string) {
  const query = useDebouncedValue(input.trim(), DEBOUNCE_MS);

  const result = useQuery({
    queryKey: queryKeys.books(query),
    queryFn: ({ signal }) => searchBooks(query, signal),
    enabled: query.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60 * 1000,
    retry: (failureCount, error) => failureCount < 1 && isRetryableSearchError(error),
  });

  return { ...result, query };
}
