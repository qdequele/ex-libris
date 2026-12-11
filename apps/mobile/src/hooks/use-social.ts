import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { Alert } from 'react-native';

import { errorMessage, friendRequestErrorMessage } from '@/lib/error-message';
import { queryClient, queryKeys } from '@/lib/query-client';
import {
  cancelFriendRequest,
  cancelLoanRequest,
  fetchFriendLibraryCopies,
  fetchFriendProfile,
  fetchFriendRequests,
  fetchFriendsWithWork,
  fetchWorkReviews,
  FRIEND_COPIES_PAGE,
  removeFriend,
  requestLoan,
  respondToFriendRequest,
  respondToLoanRequest,
  searchPeople,
  sendFriendRequest,
} from '@/lib/social';
import { nextOffset } from '@/lib/social-state';

import { afterLoanWrite } from './use-phase3';

/** Phase 4 queries and writes: friends, friends' libraries, reviews, borrow requests. */

export function useFriendRequests() {
  return useQuery({
    queryKey: queryKeys.friendRequests,
    queryFn: ({ signal }) => fetchFriendRequests(signal),
  });
}

/** `query`: already trimmed and long enough, or null (nothing searched). */
export function usePeopleSearch(query: string | null) {
  return useQuery({
    queryKey: queryKeys.people(query ?? ''),
    queryFn: ({ signal }) => searchPeople(query ?? '', signal),
    enabled: query !== null,
    // Each search counts against the throttle (60 per 10 minutes): no retry, cached a while.
    retry: false,
    staleTime: 60 * 1000,
  });
}

export function useFriendProfile(userId: string) {
  return useQuery({
    queryKey: queryKeys.friendProfile(userId),
    queryFn: ({ signal }) => fetchFriendProfile(userId, signal),
    retry: false,
  });
}

/** A friend's library, page by page (title order), searched in Postgres. */
export function useFriendCopies(householdId: string, query: string | null) {
  return useInfiniteQuery({
    queryKey: queryKeys.friendCopies(householdId, query),
    queryFn: ({ pageParam, signal }) =>
      fetchFriendLibraryCopies(householdId, query, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      nextOffset(
        pages.reduce((sum, page) => sum + page.items.length, 0),
        last.total,
        FRIEND_COPIES_PAGE,
        last.items.length,
      ),
    retry: false,
  });
}

export function useWorkReviews(workKey: string | null) {
  return useQuery({
    queryKey: queryKeys.workReviews(workKey ?? ''),
    queryFn: ({ signal }) => fetchWorkReviews(workKey ?? '', signal),
    enabled: workKey !== null,
  });
}

export function useFriendsWithWork(workKey: string | null) {
  return useQuery({
    queryKey: queryKeys.friendsWithWork(workKey ?? ''),
    queryFn: ({ signal }) => fetchFriendsWithWork(workKey ?? '', signal),
    enabled: workKey !== null,
  });
}

/** Everything a friendship change touches. */
function afterFriendsChanged(): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.friends }),
    queryClient.invalidateQueries({ queryKey: queryKeys.social }),
  ]);
}

export type FriendAction =
  | { kind: 'send'; userId: string }
  | { kind: 'cancel'; userId: string }
  | { kind: 'accept'; userId: string }
  | { kind: 'decline'; userId: string }
  | { kind: 'remove'; userId: string };

/** Sends, cancels, answers a friend request, or removes a friend. */
export function useFriendAction() {
  return useMutation({
    mutationFn: async (action: FriendAction): Promise<void> => {
      switch (action.kind) {
        case 'send':
          await sendFriendRequest(action.userId);
          return;
        case 'cancel':
          await cancelFriendRequest(action.userId);
          return;
        case 'accept':
        case 'decline':
          await respondToFriendRequest(action.userId, action.kind === 'accept');
          return;
        case 'remove':
          await removeFriend(action.userId);
          return;
      }
    },
    onSettled: () => afterFriendsChanged(),
    onError: (error) => Alert.alert(friendRequestErrorMessage(error)),
  });
}

export type BorrowAction =
  | { kind: 'request'; copyId: string; note?: string }
  | { kind: 'cancel'; loanId: string; copyId?: string };

/** Asks to borrow a friend's copy, or withdraws my request. */
export function useBorrowRequest() {
  return useMutation({
    mutationFn: (action: BorrowAction) =>
      action.kind === 'request'
        ? requestLoan(action.copyId, action.note)
        : cancelLoanRequest(action.loanId),
    onSettled: () => afterLoanWrite(),
    onError: (error) => Alert.alert(errorMessage(error)),
  });
}

/** A member of my library answers a friend's borrow request. */
export function useAnswerBorrowRequest() {
  return useMutation({
    mutationFn: ({
      loanId,
      accept,
      dueDate,
    }: {
      loanId: string;
      accept: boolean;
      dueDate?: string | null;
      copyId?: string;
    }) => respondToLoanRequest(loanId, accept, dueDate),
    onSettled: (_data, _error, variables) => afterLoanWrite(variables.copyId),
    onError: (error) => Alert.alert(errorMessage(error)),
  });
}
