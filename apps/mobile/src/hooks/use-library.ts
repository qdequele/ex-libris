import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

import { searchLibrary } from '@/lib/library';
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
  const { household, activeMember } = useHousehold();
  const filters = useLibraryFilters();
  const query = useDebouncedValue(input.trim(), DEBOUNCE_MS);
  const { indexStale } = useSyncExternalStore(searchHealth.subscribe, searchHealth.get);
  const memberIds = household.members.map((member) => member.id);

  const result = useQuery({
    queryKey: [
      ...queryKeys.libraryList(household.id),
      { query, filters, memberId: activeMember.id, indexStale },
    ],
    queryFn: ({ signal }) =>
      searchLibrary(
        { householdId: household.id, memberId: activeMember.id, memberIds, query, filters },
        signal,
      ),
    placeholderData: keepPreviousData,
    staleTime: 30 * 1000,
  });

  return { ...result, query, filters };
}
