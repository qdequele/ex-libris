import type { CopyAvailability, PersonRelation } from '@exlibris/shared';

/**
 * Pure rules of the social screens (Phase 4): what a person search result offers, what a review
 * form accepts, what a friend's copy shows. No I/O: unit tested.
 */

/** `search_people`: 3 to 50 characters. */
export const PEOPLE_QUERY = { min: 3, max: 50 } as const;
/** `friend_library_copies`: 2 to 100 characters. */
export const COPIES_QUERY = { min: 2, max: 100 } as const;

/** The query to send, or null while it is too short (nothing is searched). */
export function searchableQuery(raw: string, limits: { min: number; max: number }): string | null {
  const query = raw.trim().replace(/\s+/g, ' ');
  if ([...query].length < limits.min) return null;
  return query.slice(0, limits.max);
}

/** The action a person search result offers, from my relation to that person. */
export type PersonAction = 'add' | 'cancel' | 'accept' | 'open';

export function personAction(relation: PersonRelation): PersonAction {
  switch (relation) {
    case 'none':
      return 'add';
    case 'request_sent':
      return 'cancel';
    case 'request_received':
      return 'accept';
    case 'friend':
      return 'open';
  }
}

// ---------------------------------------------------------------------------------------------
// Reviews
// ---------------------------------------------------------------------------------------------

/** `upsert_review`: rating 1..5 or none, comment up to 2000 characters or none, not both none. */
export const MAX_COMMENT_LENGTH = 2000;

export type ReviewDraft = { rating: number | null; comment: string };

export type ReviewCheck =
  | { ok: true; rating: number | null; comment: string | null }
  | { ok: false; error: 'empty' | 'too_long' | 'invalid_rating' };

export function checkReview(draft: ReviewDraft): ReviewCheck {
  const comment = draft.comment.trim();
  if (
    draft.rating !== null &&
    (!Number.isInteger(draft.rating) || draft.rating < 1 || draft.rating > 5)
  ) {
    return { ok: false, error: 'invalid_rating' };
  }
  if ([...comment].length > MAX_COMMENT_LENGTH) return { ok: false, error: 'too_long' };
  if (draft.rating === null && comment === '') return { ok: false, error: 'empty' };
  return { ok: true, rating: draft.rating, comment: comment === '' ? null : comment };
}

/** Tapping the star already set clears the rating. */
export function nextRating(current: number | null, tapped: number): number | null {
  return current === tapped ? null : tapped;
}

/** Characters left for the comment (negative when over). */
export function commentRemaining(comment: string): number {
  return MAX_COMMENT_LENGTH - [...comment].length;
}

/** The draft differs from what is saved. */
export function reviewChanged(
  draft: ReviewDraft & { private: boolean },
  saved: { rating: number | null; comment: string | null; private: boolean } | null,
): boolean {
  if (!saved) return draft.rating !== null || draft.comment.trim() !== '';
  return (
    draft.rating !== saved.rating ||
    draft.comment.trim() !== (saved.comment ?? '') ||
    draft.private !== saved.private
  );
}

/** "4,2" (one decimal, French). */
export function formatAverage(value: number): string {
  return (Math.round(value * 10) / 10).toLocaleString('fr-FR', { maximumFractionDigits: 1 });
}

// ---------------------------------------------------------------------------------------------
// A friend's copy: availability and my request
// ---------------------------------------------------------------------------------------------

export type MyRequest = { loan_id: string; status: 'requested' | 'pending' | 'active' } | null;

/**
 * What a friend's copy shows and offers:
 * - `requestable`: available and askable ("Demander à emprunter");
 * - `requested`: my request waits for an answer (cancel offered);
 * - `offered`: the owner offered it to me (answer in Prêts);
 * - `borrowing`: I have it;
 * - `lent`: lent to someone else;
 * - `unavailable`: not askable now (offered to someone else, or asked again too soon after a
 *   decline).
 */
export type FriendCopyState =
  'requestable' | 'requested' | 'offered' | 'borrowing' | 'lent' | 'unavailable';

export function friendCopyState(copy: {
  availability: CopyAvailability;
  can_request: boolean;
  my_request: MyRequest;
}): FriendCopyState {
  switch (copy.my_request?.status) {
    case 'requested':
      return 'requested';
    case 'pending':
      return 'offered';
    case 'active':
      return 'borrowing';
    case undefined:
      break;
  }
  if (copy.can_request) return 'requestable';
  return copy.availability === 'lent' ? 'lent' : 'unavailable';
}

/** Next page offset of a paginated list, or null when everything is loaded. */
export function nextOffset(loaded: number, total: number, pageSize: number, lastPage: number) {
  return lastPage < pageSize || loaded >= total ? null : loaded;
}
