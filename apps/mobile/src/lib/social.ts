import {
  FriendLibrariesSchema,
  FriendLibraryCopiesSchema,
  FriendProfileSchema,
  FriendRequestResultSchema,
  FriendsWithWorkSchema,
  LoanSchema,
  MyFriendRequestsSchema,
  ReviewSchema,
  SearchPeopleSchema,
  SetFriendsVisibilityResultSchema,
  WorkReviewsSchema,
  type FriendLibrary,
  type FriendLibraryCopies,
  type FriendProfile,
  type FriendRequestResult,
  type FriendsVisibility,
  type FriendWithWork,
  type Loan,
  type MyFriendRequests,
  type Person,
  type Review,
  type WorkReviews,
} from '@exlibris/shared';
import { z } from 'zod';

import { callRpc, callRpcVoid } from './rpc';

/**
 * Phase 4 RPCs: people, friend requests, friends' libraries, reviews, borrow requests. Every call
 * goes through `db.rpc` without `{ get: true }`, so as a POST: `search_people` and
 * `send_friend_request` write their throttle and refuse a read-only (GET) call.
 */

// People and friend requests

export function searchPeople(query: string, signal?: AbortSignal): Promise<Person[]> {
  return callRpc('search_people', { p_query: query }, SearchPeopleSchema, signal);
}

export function sendFriendRequest(userId: string): Promise<FriendRequestResult> {
  return callRpc('send_friend_request', { p_user_id: userId }, FriendRequestResultSchema);
}

export function respondToFriendRequest(
  userId: string,
  accept: boolean,
): Promise<FriendRequestResult> {
  return callRpc(
    'respond_to_friend_request',
    { p_user_id: userId, p_accept: accept },
    FriendRequestResultSchema,
  );
}

export function cancelFriendRequest(userId: string): Promise<void> {
  return callRpcVoid('cancel_friend_request', { p_user_id: userId });
}

export function fetchFriendRequests(signal?: AbortSignal): Promise<MyFriendRequests> {
  return callRpc('my_friend_requests', {}, MyFriendRequestsSchema, signal);
}

export function removeFriend(userId: string): Promise<void> {
  return callRpcVoid('remove_friend', { p_user_id: userId });
}

// A friend, their libraries

export function fetchFriendProfile(userId: string, signal?: AbortSignal): Promise<FriendProfile> {
  return callRpc('friend_profile', { p_user_id: userId }, FriendProfileSchema, signal);
}

export function fetchFriendLibraries(
  userId: string,
  signal?: AbortSignal,
): Promise<FriendLibrary[]> {
  return callRpc('friend_libraries', { p_user_id: userId }, FriendLibrariesSchema, signal);
}

export const FRIEND_COPIES_PAGE = 50;

export function fetchFriendLibraryCopies(
  householdId: string,
  query: string | null,
  offset: number,
  signal?: AbortSignal,
): Promise<FriendLibraryCopies> {
  return callRpc(
    'friend_library_copies',
    {
      p_household_id: householdId,
      p_query: query,
      p_limit: FRIEND_COPIES_PAGE,
      p_offset: offset,
    },
    FriendLibraryCopiesSchema,
    signal,
  );
}

// Visibility

export function setFriendsVisibility(
  householdId: string,
  visibility: FriendsVisibility,
): Promise<z.infer<typeof SetFriendsVisibilityResultSchema>> {
  return callRpc(
    'set_household_friends_visibility',
    { p_household_id: householdId, p_visibility: visibility },
    SetFriendsVisibilityResultSchema,
  );
}

// Reviews

export type ReviewInput = {
  memberId: string;
  workKey: string;
  rating: number | null;
  comment: string | null;
  private: boolean;
  /** The book, for a work the member's library has no copy of (a borrowed or a friend's book). */
  book?: { title: string; authors: string[]; coverUrl: string | null };
};

export function upsertReview(input: ReviewInput): Promise<Review> {
  return callRpc(
    'upsert_review',
    {
      p_member_id: input.memberId,
      p_work_key: input.workKey,
      p_rating: input.rating,
      p_comment: input.comment,
      p_private: input.private,
      p_title: input.book?.title ?? null,
      p_authors: input.book?.authors ?? null,
      p_cover_url: input.book?.coverUrl ?? null,
    },
    ReviewSchema,
  );
}

export function deleteReview(memberId: string, workKey: string): Promise<void> {
  return callRpcVoid('delete_review', { p_member_id: memberId, p_work_key: workKey });
}

export function fetchWorkReviews(workKey: string, signal?: AbortSignal): Promise<WorkReviews> {
  return callRpc('work_reviews', { p_work_key: workKey }, WorkReviewsSchema, signal);
}

// Who has this book, borrow requests

export function fetchFriendsWithWork(
  workKey: string,
  signal?: AbortSignal,
): Promise<FriendWithWork[]> {
  return callRpc('friends_with_work', { p_work_key: workKey }, FriendsWithWorkSchema, signal);
}

/** Asks a friend's library for a copy, into my active library (default of `request_loan`). */
export function requestLoan(copyId: string, note?: string): Promise<Loan> {
  return callRpc('request_loan', { p_copy_id: copyId, p_note: note ?? null }, LoanSchema);
}

/** `dueDate`: `YYYY-MM-DD`, optional, accepting only. */
export function respondToLoanRequest(
  loanId: string,
  accept: boolean,
  dueDate?: string | null,
): Promise<Loan> {
  return callRpc(
    'respond_to_loan_request',
    { p_loan_id: loanId, p_accept: accept, p_due_date: accept ? (dueDate ?? null) : null },
    LoanSchema,
  );
}

export function cancelLoanRequest(loanId: string): Promise<Loan> {
  return callRpc('cancel_loan_request', { p_loan_id: loanId }, LoanSchema);
}
