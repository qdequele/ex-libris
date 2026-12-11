import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { syncLibraryIndex } from '@/lib/copies';
import { fetchMyInvites } from '@/lib/invites';
import { countCopiesByHousehold, fetchFriends, setActiveHousehold } from '@/lib/libraries';
import { libraryFiltersStore } from '@/lib/library-filters-store';
import { allLoans, fetchMyLoans } from '@/lib/loans';
import { fetchReads } from '@/lib/library';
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

/** While a proposal waits on the other side, its answer is fetched sooner than the notification poll. */
const PENDING_LOAN_POLL_MS = 10 * 1000;

export function useMyLoans() {
  return useQuery({
    queryKey: queryKeys.myLoans,
    queryFn: ({ signal }) => fetchMyLoans(signal),
    refetchInterval: (query) =>
      query.state.data && allLoans(query.state.data).some((loan) => loan.status === 'pending')
        ? PENDING_LOAN_POLL_MS
        : false,
  });
}

/**
 * Every read of the profile. Reads attach to a work and a profile, so this is where the status of
 * a book lent to me lives (the lender's index only carries their own library's reads).
 */
export function useMemberReads(memberId: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.memberReads(memberId),
    queryFn: ({ signal }) => fetchReads([memberId], undefined, signal),
    enabled,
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
  const query = useQuery({
    queryKey: queryKeys.notifications,
    queryFn: ({ signal }) => fetchNotifications(signal),
    refetchInterval: NOTIFICATIONS_POLL_MS,
    retry: false,
  });

  // A new notification means someone else changed something: refetch what it may concern.
  const newest = query.data?.[0]?.id ?? null;
  const seen = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (query.data === undefined) return;
    const first = seen.current === undefined;
    if (!first && newest !== seen.current) void refreshAfterRemoteChange();
    seen.current = newest;
  }, [newest, query.data]);

  return query;
}

/**
 * Someone else changed shared state (joined, accepted, returned...). Their write queued index
 * updates for my libraries too: flush the outbox, then refetch what it may concern.
 */
async function refreshAfterRemoteChange(): Promise<void> {
  await syncLibraryIndex();
  const keys: (readonly unknown[])[] = [
    queryKeys.context,
    queryKeys.myInvites,
    queryKeys.myLoans,
    queryKeys.friends,
    ['library'],
    ['copy'],
  ];
  await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

/** Everything a loan changes: my loans, the copy, its provenance and the library list. */
export async function afterLoanWrite(copyId?: string): Promise<void> {
  // The index learns about the loan through the sync outbox: flush it before refetching.
  await syncLibraryIndex();
  const keys: (readonly unknown[])[] = [queryKeys.myLoans, queryKeys.notifications, ['library']];
  if (copyId) keys.push(queryKeys.copy(copyId));
  await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}
