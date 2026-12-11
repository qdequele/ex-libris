import type { SearchTokenResponse } from '@exlibris/shared';

/**
 * In-memory cache of the Meilisearch tenant token. Never persisted: a token is cheap to get
 * and is bound to the signed-in user's households.
 *
 * Pure (no React Native import) so the refresh decisions are unit-tested.
 */

export type SearchToken = {
  token: string;
  url: string;
  expiresAtMs: number;
  householdIds: string[];
};

/** A token is replaced this long before it expires, so a search never races its expiry. */
export const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

export function toSearchToken(response: SearchTokenResponse): SearchToken {
  return {
    token: response.token,
    url: response.url,
    expiresAtMs: Date.parse(response.expiresAt),
    householdIds: response.householdIds,
  };
}

export function tokenNeedsRefresh(
  token: SearchToken | null,
  nowMs: number,
  marginMs = TOKEN_REFRESH_MARGIN_MS,
): boolean {
  if (token === null) return true;
  if (!Number.isFinite(token.expiresAtMs)) return true;
  return nowMs >= token.expiresAtMs - marginMs;
}

/** True when Meilisearch rejected the token: get a new one and try once more. */
export function isTokenRejection(status: number | undefined): boolean {
  return status === 401 || status === 403;
}

export class SearchTokenStore {
  private current: SearchToken | null = null;
  private pending: Promise<SearchToken> | null = null;
  /** Bumped by `invalidate()`: a fetch started before it must not repopulate the cache. */
  private generation = 0;

  constructor(
    private readonly fetchToken: () => Promise<SearchTokenResponse>,
    private readonly now: () => number = Date.now,
  ) {}

  /** A valid token, fetched at most once at a time. */
  get(): Promise<SearchToken> {
    if (!tokenNeedsRefresh(this.current, this.now())) {
      return Promise.resolve(this.current as SearchToken);
    }
    if (this.pending) return this.pending;

    const generation = this.generation;
    const request = this.fetchToken()
      .then((response) => {
        const token = toSearchToken(response);
        if (generation === this.generation) this.current = token;
        return token;
      })
      .finally(() => {
        if (this.pending === request) this.pending = null;
      });
    this.pending = request;
    return request;
  }

  /** Drop the cached token (rejected by Meilisearch, sign-out, households changed). */
  invalidate(): void {
    this.generation += 1;
    this.current = null;
    this.pending = null;
  }

  peek(): SearchToken | null {
    return this.current;
  }
}
