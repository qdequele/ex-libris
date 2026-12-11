import { useQuery } from '@tanstack/react-query';

import { syncLibraryIndex } from '@/lib/copies';
import { fetchMyInvites } from '@/lib/invites';
import { countCopiesByHousehold, fetchFriends, setActiveHousehold } from '@/lib/libraries';
import { libraryFiltersStore } from '@/lib/library-filters-store';
import { fetchMyLoans } from '@/lib/loans';
import { fetchNotifications } from '@/lib/notifications';
import { queryClient, queryKeys } from '@/lib/query-client';
import { resetSearchClient } from '@/lib/search';

/**
 * After the set of libraries or the active one changed (switch, create, join, leave, delete):
 * a new search token (it lists the caller's libraries), default filters, and every query
 * refetched, so no screen shows the previous library.
 */
export async function afterLibrariesChanged(): Promise<void> {
  resetSearchClient();
  libraryFiltersStore.reset();
  await queryClient.invalidateQueries();
}

export async function switchLibrary(householdId: string): Promise<void> {
  await setActiveHousehold(householdId);
  await afterLibrariesChanged();
}

export function useLibraryCounts(householdIds: readonly string[]) {
  return useQuery({
    queryKey: queryKeys.libraryCounts(householdIds),
    queryFn: () => countCopiesByHousehold(householdIds),
    enabled: householdIds.length > 0,
  });
}

export function useMyLoans() {
  return useQuery({
    queryKey: queryKeys.myLoans,
    queryFn: ({ signal }) => fetchMyLoans(signal),
  });
}

export function useFriends() {
  return useQuery({
    queryKey: queryKeys.friends,
    queryFn: ({ signal }) => fetchFriends(signal),
  });
}

export function useMyInvites() {
  return useQuery({
    queryKey: queryKeys.myInvites,
    queryFn: ({ signal }) => fetchMyInvites(signal),
  });
}

const NOTIFICATIONS_POLL_MS = 30 * 1000;

/** In-app notifications, polled while the app is open (no Realtime subscription yet). */
export function useNotifications() {
  return useQuery({
    queryKey: queryKeys.notifications,
    queryFn: ({ signal }) => fetchNotifications(signal),
    refetchInterval: NOTIFICATIONS_POLL_MS,
    // A missing table (backend not migrated yet) must not show an error everywhere.
    retry: false,
  });
}

/** Everything a loan changes: my loans, the copy, its provenance and the library list. */
export async function afterLoanWrite(copyId?: string): Promise<void> {
  // The index learns about the loan through the sync outbox: flush it before refetching.
  await syncLibraryIndex();
  const keys: (readonly unknown[])[] = [queryKeys.myLoans, queryKeys.notifications, ['library']];
  if (copyId) keys.push(queryKeys.copy(copyId));
  await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}
