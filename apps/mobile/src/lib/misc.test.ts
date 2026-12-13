import { describe, expect, it, vi } from 'vitest';

import { strings } from '../strings';

import { bookFromLookup, decodeConfirmBook, encodeConfirmBook } from './add-params';
import { errorMessage, friendRequestErrorMessage } from './error-message';
import { appErrorKind, isAbortError } from './errors';
import { copyRowToDoc } from './library-docs';
import { needsOnboarding } from './onboarding';
import { createSearchHealthStore } from './search-health';
import { cleanName, isPlausibleEmail, sanitizeOtp } from './validation';

describe('appErrorKind', () => {
  it('classifies Postgres and network errors', () => {
    expect(appErrorKind({ code: '42501', message: 'not_allowed' })).toBe('not_allowed');
    expect(appErrorKind({ code: 'P0002' })).toBe('not_found');
    expect(appErrorKind({ code: '22023' })).toBe('invalid');
    expect(appErrorKind(new TypeError('Network request failed'))).toBe('network');
    expect(appErrorKind({ status: 0 })).toBe('network');
    expect(appErrorKind('boom')).toBe('unknown');
    // A cooldown the app does not know by name yet still reads as "too soon".
    expect(appErrorKind({ code: 'PT429', message: 'some_new_cooldown' })).toBe('too_soon');
  });

  it('recognises aborts', () => {
    expect(isAbortError(new DOMException('aborted', 'AbortError'))).toBe(true);
    expect(isAbortError(new Error('x'))).toBe(false);
  });
});

describe('needsOnboarding', () => {
  it('is true until onboarded_at is set', () => {
    expect(needsOnboarding({ profile: { onboarded_at: null } })).toBe(true);
    expect(needsOnboarding({ profile: {} })).toBe(true);
    expect(needsOnboarding({ profile: { onboarded_at: '2026-12-11T10:05:00+00:00' } })).toBe(false);
    expect(needsOnboarding({ profile: null })).toBe(false);
  });
});

describe('search health store', () => {
  it('notifies only on change', () => {
    const store = createSearchHealthStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.markFresh();
    expect(listener).not.toHaveBeenCalled();
    store.markStale();
    store.markStale();
    expect(store.get().indexStale).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('validation', () => {
  it('checks e-mails, codes and names', () => {
    expect(isPlausibleEmail(' lecteur@example.fr ')).toBe(true);
    expect(isPlausibleEmail('lecteur@example')).toBe(false);
    expect(sanitizeOtp('12 34-567')).toBe('123456');
    expect(cleanName('  Marie   Curie ')).toBe('Marie Curie');
    expect(cleanName('   ')).toBeNull();
    expect(cleanName('x'.repeat(101))).toBeNull();
  });
});

describe('copyRowToDoc', () => {
  it('maps a copy row and its reads to a library document', () => {
    const doc = copyRowToDoc(
      {
        id: 'c1',
        household_id: 'h1',
        work_key: 'ol:OL1W',
        ol_work_id: 'OL1W',
        isbn: null,
        title_snapshot: 'Dune',
        authors_snapshot: ['Frank Herbert'],
        cover_url_snapshot: null,
        status: 'home',
        location: 'Salon',
        added_via: 'search',
        created_at: '2026-12-11T10:00:00Z',
      },
      [
        { member_id: 'm1', work_key: 'ol:OL1W', status: 'read', finished_at: null },
        { member_id: 'm2', work_key: 'ol:OL2W', status: 'read', finished_at: null },
      ],
    );
    expect(doc).toMatchObject({
      id: 'c1',
      title: 'Dune',
      status: 'home',
      added_via: 'search',
      created_at: Date.parse('2026-12-11T10:00:00Z') / 1000,
      read_by: ['m1'],
      reading_by: [],
    });
  });
});

describe('add-confirm params', () => {
  it('round-trips a catalogue book and rejects garbage', () => {
    const book = {
      kind: 'catalogue' as const,
      olWorkId: 'OL10263W',
      olEditionId: 'OL1M',
      isbn: '9782070612758',
      title: 'Le Petit Prince',
      authors: ['Antoine de Saint-Exupéry'],
      coverUrl: null,
    };
    expect(decodeConfirmBook(encodeConfirmBook(book))).toEqual(book);
    // A work only the BnF describes: no Open Library edition, no cover.
    const bnf = { ...book, olWorkId: 'BNFc9fa3d05037c9d7aW', olEditionId: null };
    expect(decodeConfirmBook(encodeConfirmBook(bnf))).toEqual(bnf);
    expect(decodeConfirmBook('{')).toBeNull();
    expect(decodeConfirmBook(JSON.stringify({ ...book, olWorkId: 'nope' }))).toBeNull();
    expect(decodeConfirmBook(undefined)).toBeNull();
  });

  it('builds a catalogue book only when the lookup found a work', () => {
    expect(
      bookFromLookup({
        isbn: '9782070612758',
        source: 'googlebooks',
        book: null,
        editionId: null,
        metadata: null,
      }),
    ).toBeNull();
  });
});

describe('error messages', () => {
  const rpc = (message: string) => ({ message, code: 'PT429', status: 429 });

  it('explains the borrow request cooldown', () => {
    expect(errorMessage(rpc('request_cooldown'))).toBe(strings.errors.rpc.request_cooldown);
  });

  it('says kindly that a friend request is blocked for now', () => {
    expect(friendRequestErrorMessage(rpc('too_many_attempts'))).toBe(strings.people.requestTooSoon);
    expect(errorMessage(rpc('too_many_attempts'))).toBe(strings.errors.rpc.too_many_attempts);
    expect(friendRequestErrorMessage(rpc('user_not_found'))).toBe(
      strings.errors.rpc.user_not_found,
    );
  });

  it('falls back on the error kind for unknown 429 messages', () => {
    expect(errorMessage(rpc('some_new_limit'))).toBe(strings.errors.tooSoon);
  });
});
