import { useQuery } from '@tanstack/react-query';

import { preferenceKeys } from '@/lib/preferences';
import { queryClient, queryKeys } from '@/lib/query-client';
import { LIST_SORTS, type ListSort } from '@/lib/reading-list-state';
import {
  ensureWishlist,
  fetchFriendWishlist,
  fetchReadingList,
  fetchReadingLists,
} from '@/lib/reading-lists';
import { useHousehold } from '@/providers/household';

import { usePreference } from './use-preference';

/** The reading lists of the active library. */
export function useReadingLists() {
  const { household } = useHousehold();
  return useQuery({
    queryKey: queryKeys.readingLists(household.id),
    queryFn: ({ signal }) => fetchReadingLists(household.id, signal),
  });
}

/** One reading list; `null` once it is gone. */
export function useReadingList(listId: string) {
  return useQuery({
    queryKey: queryKeys.readingList(listId),
    queryFn: ({ signal }) => fetchReadingList(listId, signal),
  });
}

/** The order lists are shown in, kept on the device for every list. */
export function useListSort(): [ListSort, (sort: ListSort) => void] {
  return usePreference(preferenceKeys.listSort, 'recent', LIST_SORTS);
}

/** The id of the active library's wishlist, created on first use. */
export function useWishlistId() {
  const { household } = useHousehold();
  return useQuery({
    queryKey: [...queryKeys.readingLists(household.id), 'wishlist-id'],
    queryFn: () => ensureWishlist(household.id),
    staleTime: Infinity,
  });
}

/** The wishlist of a friend's library. */
export function useFriendWishlist(householdId: string) {
  return useQuery({
    queryKey: ['friend-wishlist', householdId],
    queryFn: ({ signal }) => fetchFriendWishlist(householdId, signal),
  });
}

/** After a change to lists: the overview and every open list are read again. */
export function afterReadingListsChanged(householdId: string): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.readingLists(householdId) }),
    queryClient.invalidateQueries({ queryKey: ['reading-list'] }),
  ]).then(() => undefined);
}
