import { Meilisearch, MeilisearchApiError } from 'meilisearch';

import { fetchSearchToken } from './functions';
import { isTokenRejection, SearchTokenStore, type SearchToken } from './search-token-store';

/**
 * Every Meilisearch call goes through a tenant token issued by the `search-token` Edge
 * Function: no static key in the app. The token is cached in memory, refreshed before it
 * expires, and replaced once when Meilisearch rejects it.
 */
export const searchTokens = new SearchTokenStore(fetchSearchToken);

let cachedClient: { token: string; url: string; client: Meilisearch } | null = null;

function clientFor(token: SearchToken): Meilisearch {
  if (cachedClient?.token !== token.token || cachedClient.url !== token.url) {
    cachedClient = {
      token: token.token,
      url: token.url,
      client: new Meilisearch({ host: token.url, apiKey: token.token, timeout: 10_000 }),
    };
  }
  return cachedClient.client;
}

export async function withSearchClient<T>(
  run: (client: Meilisearch, token: SearchToken) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const token = await searchTokens.get();
    try {
      return await run(clientFor(token), token);
    } catch (error) {
      if (
        attempt === 0 &&
        error instanceof MeilisearchApiError &&
        isTokenRejection(error.response.status)
      ) {
        searchTokens.invalidate();
        continue;
      }
      throw error;
    }
  }
}

/** Forget the token (sign-out, households changed). */
export function resetSearchClient(): void {
  searchTokens.invalidate();
  cachedClient = null;
}
