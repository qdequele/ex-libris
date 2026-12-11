import { useQuery } from '@tanstack/react-query';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { syncLibraryIndex } from '@/lib/copies';
import { fetchMyInvites } from '@/lib/invites';
import { countCopiesByHousehold, fetchFriends, setActiveHousehold } from '@/lib/libraries';
import { libraryFiltersStore } from '@/lib/library-filters-store';
import { allLoans, fetchMyLoans } from '@/lib/loans';
import { fetchReads } from '@/lib/library';
import { fetchNotifications } from '@/lib/notifications';
import { queryClient, queryKeys } from '@/lib/query-client';
import { resetSearchClient } from '@/lib/search';
import { supabase } from '@/lib/supabase';
import { useSession } from '@/providers/session';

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

/**
 * While a proposal or a borrow request waits on the other side, its answer is fetched sooner than
 * the notification poll.
 */
const PENDING_LOAN_POLL_MS = 10 * 1000;

export function useMyLoans() {
  return useQuery({
    queryKey: queryKeys.myLoans,
    queryFn: ({ signal }) => fetchMyLoans(signal),
    refetchInterval: (query) =>
      query.state.data &&
      allLoans(query.state.data).some(
        (loan) => loan.status === 'pending' || loan.status === 'requested',
      )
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

/** Realtime pushes new rows; this slow poll only covers a dropped socket. */
const NOTIFICATIONS_POLL_MS = 2 * 60 * 1000;

/** The newest notification already seen, shared by every mounted `useNotifications`. */
let seenNewest: string | null | undefined;

/**
 * In-app notifications: a Realtime subscription to my new rows, a slow poll as a fallback, and a
 * refetch when the app comes back to the foreground or a screen using it regains focus.
 */
export function useNotifications() {
  const userId = useSession().session?.user.id ?? null;
  const query = useQuery({
    queryKey: queryKeys.notifications,
    queryFn: ({ signal }) => fetchNotifications(signal),
    refetchInterval: NOTIFICATIONS_POLL_MS,
    retry: false,
    enabled: userId !== null,
  });

  // One channel per hook instance (two screens may use the hook at once), renewed on return to
  // the foreground since the socket may have been closed meanwhile. Removed on sign-out.
  const instance = useId();
  const [channelKey, setChannelKey] = useState(0);
  useEffect(() => {
    if (!userId) return;
    const channel = supabase
      .channel(`notifications:${userId}:${instance}:${channelKey}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `user_id=eq.${userId}`,
        },
        () => void queryClient.invalidateQueries({ queryKey: queryKeys.notifications }),
      )
      .subscribe();
    return () => void supabase.removeChannel(channel);
  }, [userId, instance, channelKey]);

  useEffect(() => {
    let wasBackground = false;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' && wasBackground) {
        wasBackground = false;
        setChannelKey((key) => key + 1);
        void queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
      } else if (state === 'background') {
        wasBackground = true;
      }
    });
    return () => subscription.remove();
  }, []);

  const focused = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focused.current) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
      }
      focused.current = true;
    }, []),
  );

  // A new notification means someone else changed something: refetch what it may concern (once,
  // however many screens use the hook).
  const newest = query.data?.[0]?.id ?? null;
  useEffect(() => {
    if (query.data === undefined) return;
    if (seenNewest !== undefined && newest !== seenNewest) void refreshAfterRemoteChange();
    seenNewest = newest;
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
    queryKeys.social,
    ['library'],
    ['copy'],
  ];
  await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

/** Everything a loan changes: my loans, the copy, its provenance and the library list. */
export async function afterLoanWrite(copyId?: string): Promise<void> {
  // The index learns about the loan through the sync outbox: flush it before refetching.
  await syncLibraryIndex();
  const keys: (readonly unknown[])[] = [
    queryKeys.myLoans,
    queryKeys.notifications,
    queryKeys.social,
    ['library'],
  ];
  if (copyId) keys.push(queryKeys.copy(copyId));
  await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}
