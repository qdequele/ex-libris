import type { SearchTokenResponse } from '@exlibris/shared';
import { describe, expect, it, vi } from 'vitest';

import {
  isTokenRejection,
  SearchTokenStore,
  TOKEN_REFRESH_MARGIN_MS,
  tokenNeedsRefresh,
  type SearchToken,
} from './search-token-store';

const NOW = Date.parse('2026-12-11T10:00:00Z');

function response(token: string, expiresInMs: number): SearchTokenResponse {
  return {
    token,
    url: 'http://127.0.0.1:7711',
    expiresAt: new Date(NOW + expiresInMs).toISOString(),
    indexes: {
      books: 'exlibris_books',
      library: 'exlibris_library',
      editions: 'exlibris_editions',
    },
    householdIds: ['h1'],
  };
}

const token = (expiresAtMs: number): SearchToken => ({
  token: 't',
  url: 'u',
  expiresAtMs,
  householdIds: [],
});

describe('tokenNeedsRefresh', () => {
  it('refreshes when there is no token', () => {
    expect(tokenNeedsRefresh(null, NOW)).toBe(true);
  });

  it('keeps a token far from expiry', () => {
    expect(tokenNeedsRefresh(token(NOW + 60 * 60 * 1000), NOW)).toBe(false);
  });

  it('refreshes within the margin before expiry', () => {
    expect(tokenNeedsRefresh(token(NOW + TOKEN_REFRESH_MARGIN_MS - 1), NOW)).toBe(true);
  });

  it('refreshes a token with an unparsable expiry', () => {
    expect(tokenNeedsRefresh(token(Number.NaN), NOW)).toBe(true);
  });
});

describe('isTokenRejection', () => {
  it('is true for 401 and 403 only', () => {
    expect(isTokenRejection(401)).toBe(true);
    expect(isTokenRejection(403)).toBe(true);
    expect(isTokenRejection(404)).toBe(false);
    expect(isTokenRejection(undefined)).toBe(false);
  });
});

describe('SearchTokenStore', () => {
  it('fetches once and reuses a valid token', async () => {
    const fetchToken = vi.fn(async () => response('a', 60 * 60 * 1000));
    const store = new SearchTokenStore(fetchToken, () => NOW);
    expect((await store.get()).token).toBe('a');
    expect((await store.get()).token).toBe('a');
    expect(fetchToken).toHaveBeenCalledTimes(1);
  });

  it('shares one in-flight request between concurrent callers', async () => {
    const fetchToken = vi.fn(async () => response('a', 60 * 60 * 1000));
    const store = new SearchTokenStore(fetchToken, () => NOW);
    const [first, second] = await Promise.all([store.get(), store.get()]);
    expect(first).toBe(second);
    expect(fetchToken).toHaveBeenCalledTimes(1);
  });

  it('refetches a token close to expiry', async () => {
    let now = NOW;
    const fetchToken = vi
      .fn<() => Promise<SearchTokenResponse>>()
      .mockResolvedValueOnce(response('a', 10 * 60 * 1000))
      .mockResolvedValueOnce(response('b', 70 * 60 * 1000));
    const store = new SearchTokenStore(fetchToken, () => now);
    expect((await store.get()).token).toBe('a');
    now += 6 * 60 * 1000;
    expect((await store.get()).token).toBe('b');
  });

  it('refetches after invalidate, and ignores a fetch started before it', async () => {
    let resolveFirst: (value: SearchTokenResponse) => void = () => undefined;
    const fetchToken = vi
      .fn<() => Promise<SearchTokenResponse>>()
      .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
      .mockResolvedValueOnce(response('b', 60 * 60 * 1000));
    const store = new SearchTokenStore(fetchToken, () => NOW);
    const stale = store.get();
    store.invalidate();
    resolveFirst(response('a', 60 * 60 * 1000));
    await stale;
    expect(store.peek()).toBeNull();
    expect((await store.get()).token).toBe('b');
  });

  it('does not cache a failed fetch', async () => {
    const fetchToken = vi
      .fn<() => Promise<SearchTokenResponse>>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce(response('a', 60 * 60 * 1000));
    const store = new SearchTokenStore(fetchToken, () => NOW);
    await expect(store.get()).rejects.toThrow('down');
    expect((await store.get()).token).toBe('a');
  });
});
