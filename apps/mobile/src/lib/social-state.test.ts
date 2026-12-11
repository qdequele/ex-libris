import { describe, expect, it } from 'vitest';

import {
  checkReview,
  commentRemaining,
  COPIES_QUERY,
  formatAverage,
  friendCopyState,
  MAX_COMMENT_LENGTH,
  nextOffset,
  nextRating,
  PEOPLE_QUERY,
  personAction,
  reviewChanged,
  searchableQuery,
} from './social-state';

describe('searchableQuery', () => {
  it('waits for three letters before searching people', () => {
    expect(searchableQuery('Da', PEOPLE_QUERY)).toBeNull();
    expect(searchableQuery('  Da  ', PEOPLE_QUERY)).toBeNull();
    expect(searchableQuery('Dan', PEOPLE_QUERY)).toBe('Dan');
  });

  it('collapses spaces and caps the length', () => {
    expect(searchableQuery('  Claire   E ', PEOPLE_QUERY)).toBe('Claire E');
    expect(searchableQuery('x'.repeat(80), PEOPLE_QUERY)).toHaveLength(PEOPLE_QUERY.max);
  });

  it('searches a library from two letters', () => {
    expect(searchableQuery('C', COPIES_QUERY)).toBeNull();
    expect(searchableQuery('Ca', COPIES_QUERY)).toBe('Ca');
  });
});

describe('personAction', () => {
  it('offers one action per relation', () => {
    expect(personAction('none')).toBe('add');
    expect(personAction('request_sent')).toBe('cancel');
    expect(personAction('request_received')).toBe('accept');
    expect(personAction('friend')).toBe('open');
  });
});

describe('checkReview', () => {
  it('accepts a rating, a comment or both', () => {
    expect(checkReview({ rating: 4, comment: '' })).toEqual({ ok: true, rating: 4, comment: null });
    expect(checkReview({ rating: null, comment: '  Beau  ' })).toEqual({
      ok: true,
      rating: null,
      comment: 'Beau',
    });
    expect(checkReview({ rating: 5, comment: 'Oui' })).toEqual({
      ok: true,
      rating: 5,
      comment: 'Oui',
    });
  });

  it('refuses an empty review, a bad rating and a long comment', () => {
    expect(checkReview({ rating: null, comment: '   ' })).toEqual({ ok: false, error: 'empty' });
    expect(checkReview({ rating: 0, comment: '' })).toEqual({ ok: false, error: 'invalid_rating' });
    expect(checkReview({ rating: 6, comment: '' })).toEqual({ ok: false, error: 'invalid_rating' });
    expect(checkReview({ rating: 2.5, comment: '' })).toEqual({
      ok: false,
      error: 'invalid_rating',
    });
    expect(checkReview({ rating: 3, comment: 'a'.repeat(MAX_COMMENT_LENGTH + 1) })).toEqual({
      ok: false,
      error: 'too_long',
    });
    expect(checkReview({ rating: 3, comment: 'a'.repeat(MAX_COMMENT_LENGTH) }).ok).toBe(true);
  });

  it('counts characters, not UTF-16 units', () => {
    expect(commentRemaining('')).toBe(MAX_COMMENT_LENGTH);
    expect(commentRemaining('été')).toBe(MAX_COMMENT_LENGTH - 3);
    expect(commentRemaining('📚')).toBe(MAX_COMMENT_LENGTH - 1);
  });
});

describe('review form', () => {
  it('clears the rating when the same star is tapped', () => {
    expect(nextRating(null, 3)).toBe(3);
    expect(nextRating(3, 4)).toBe(4);
    expect(nextRating(4, 4)).toBeNull();
  });

  it('knows when the draft differs from what is saved', () => {
    const saved = { rating: 4, comment: 'Bien', private: false };
    expect(reviewChanged({ rating: 4, comment: 'Bien ', private: false }, saved)).toBe(false);
    expect(reviewChanged({ rating: 5, comment: 'Bien', private: false }, saved)).toBe(true);
    expect(reviewChanged({ rating: 4, comment: 'Bien', private: true }, saved)).toBe(true);
    expect(reviewChanged({ rating: null, comment: '', private: false }, null)).toBe(false);
    expect(reviewChanged({ rating: 2, comment: '', private: false }, null)).toBe(true);
  });

  it('writes the average the French way', () => {
    expect(formatAverage(4.25)).toBe('4,3');
    expect(formatAverage(4)).toBe('4');
  });
});

describe('friendCopyState', () => {
  const copy = { availability: 'available' as const, can_request: true, my_request: null };

  it('offers a request on an available copy', () => {
    expect(friendCopyState(copy)).toBe('requestable');
  });

  it('shows my own request first', () => {
    expect(
      friendCopyState({
        ...copy,
        can_request: false,
        my_request: { loan_id: 'l', status: 'requested' },
      }),
    ).toBe('requested');
    expect(
      friendCopyState({
        ...copy,
        can_request: false,
        my_request: { loan_id: 'l', status: 'pending' },
      }),
    ).toBe('offered');
    expect(
      friendCopyState({
        availability: 'lent',
        can_request: false,
        my_request: { loan_id: 'l', status: 'active' },
      }),
    ).toBe('borrowing');
  });

  it('says why a copy cannot be asked for', () => {
    expect(friendCopyState({ availability: 'lent', can_request: false, my_request: null })).toBe(
      'lent',
    );
    // Cooldown after a decline, or offered to someone else.
    expect(friendCopyState({ ...copy, can_request: false })).toBe('unavailable');
  });
});

describe('nextOffset', () => {
  it('stops at the last page or the total', () => {
    expect(nextOffset(50, 120, 50, 50)).toBe(50);
    expect(nextOffset(100, 120, 50, 50)).toBe(100);
    expect(nextOffset(120, 120, 50, 20)).toBeNull();
    expect(nextOffset(100, 100, 50, 50)).toBeNull();
  });
});
