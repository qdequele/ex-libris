import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

import { searchLibrary } from '@/lib/library';
import { DEFAULT_FILTERS, type LibraryFilters } from '@/lib/library-filters';
import { libraryFiltersStore } from '@/lib/library-filters-store';
import { queryKeys } from '@/lib/query-client';
import { searchHealth } from '@/lib/search-health';
import { useHousehold } from '@/providers/household';

import { useDebouncedValue } from './use-debounced-value';

const DEBOUNCE_MS = 150;

export function useLibraryFilters() {
  return useSyncExternalStore(libraryFiltersStore.subscribe, libraryFiltersStore.get);
}

/**
 * Search-as-you-type in the library (Meilisearch, or Postgres when search is unavailable). The
 * previous results stay on screen while the next query loads; an outdated request is aborted.
 */
export function useLibrarySearch(input: string) {
  const filters = useLibraryFilters();
  const query = useDebouncedValue(input.trim(), DEBOUNCE_MS);
  const result = useLibraryQuery(query, filters, true);
  return { ...result, query, filters };
}

/**
 * The whole library of the active profile, whatever the search and filters on screen: the home
 * screen's counts and shelves. Same query key as an unfiltered search, so it shares its cache.
 */
export function useLibraryOverview() {
  return useLibraryQuery('', DEFAULT_FILTERS, false);
}

function useLibraryQuery(query: string, filters: LibraryFilters, keepPrevious: boolean) {
  const { household, activeMember } = useHousehold();
  const { indexStale } = useSyncExternalStore(searchHealth.subscribe, searchHealth.get);
  const memberIds = household.members.map((member) => member.id);

  return useQuery({
    queryKey: [
      ...queryKeys.libraryList(household.id),
      { query, filters, memberId: activeMember.id, indexStale },
    ],
    queryFn: ({ signal }) =>
      searchLibrary(
        { householdId: household.id, memberId: activeMember.id, memberIds, query, filters },
        signal,
      ),
    placeholderData: keepPrevious ? keepPreviousData : undefined,
    staleTime: 30 * 1000,
  });
}
