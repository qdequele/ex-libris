import { createHmac } from 'node:crypto';
import { MEILI_KEYS, SearchTokenResponseSchema } from '@exlibris/shared';
import { describe, expect, it } from 'vitest';
import { serveFunction } from '../../functions/_shared/http.ts';
import { createTenantToken } from '../../functions/_shared/tenant-token.ts';
import {
  createSearchTokenHandler,
  TOKEN_TTL_SECONDS,
} from '../../functions/search-token/handler.ts';
import { decodeJwt, jsonResponse, mockFetch } from './mock-fetch.ts';

const MINE = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const OTHER = '33333333-3333-4333-8333-333333333333';
const PARENT_KEY = 'tenant-parent-key-value';
const NOW = new Date('2026-12-11T12:00:00Z');

function handler(householdIds: unknown, userStatus = 200) {
  const mock = mockFetch([
    {
      url: /\/auth\/v1\/user$/,
      respond: () =>
        userStatus === 200 ? jsonResponse({ id: 'user-1' }) : jsonResponse({}, userStatus),
    },
    {
      method: 'POST',
      url: /\/rest\/v1\/rpc\/my_household_ids$/,
      respond: () => jsonResponse(householdIds),
    },
  ]);
  const serve = serveFunction(
    'search-token',
    createSearchTokenHandler({
      supabase: { url: 'http://kong:8000', anonKey: 'anon', fetch: mock.fetch },
      meiliPublicUrl: 'http://localhost:7711',
      tenantParentKey: PARENT_KEY,
      now: () => NOW,
    }),
  );
  return { serve, mock };
}

const post = (token?: string) =>
  new Request('http://localhost/search-token', {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

describe('tenant token', () => {
  it('is an HS256 JWT signed with the parent key', async () => {
    const token = await createTenantToken({
      apiKey: PARENT_KEY,
      apiKeyUid: MEILI_KEYS.tenantParent.uid,
      searchRules: { exlibris_books: {} },
      expiresAt: NOW,
    });
    const [header, payload, signature] = token.split('.');
    const expected = createHmac('sha256', PARENT_KEY)
      .update(`${header}.${payload}`)
      .digest('base64url');
    expect(signature).toBe(expected);
    expect(decodeJwt(token).header).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(decodeJwt(token).payload.exp).toBe(NOW.getTime() / 1000);
  });
});

describe('search-token', () => {
  it("restricts the library index to the caller's households and the copies lent to them", async () => {
    const { serve, mock } = handler(MINE);
    const response = await serve(post('user-jwt'));
    expect(response.status).toBe(200);
    const body = SearchTokenResponseSchema.parse(await response.json());
    expect(body.url).toBe('http://localhost:7711');
    expect(body.indexes).toEqual({
      books: 'exlibris_books',
      library: 'exlibris_library',
      editions: 'exlibris_editions',
    });
    expect(body.householdIds).toEqual(MINE);
    // Ten minutes: a removed member loses the library search quickly.
    expect(TOKEN_TTL_SECONDS).toBe(600);
    expect(body.expiresAt).toBe(new Date(NOW.getTime() + 600_000).toISOString());

    const { payload } = decodeJwt(body.token);
    expect(payload).toEqual({
      apiKeyUid: MEILI_KEYS.tenantParent.uid,
      exp: NOW.getTime() / 1000 + TOKEN_TTL_SECONDS,
      searchRules: {
        exlibris_editions: {},
        // Older app builds still search the work index.
        exlibris_books: {},
        exlibris_library: {
          filter:
            `household_id IN ["${MINE[0]}", "${MINE[1]}"] OR ` +
            `borrower_household_id IN ["${MINE[0]}", "${MINE[1]}"]`,
        },
      },
    });
    expect(body.token).not.toContain(PARENT_KEY);
    expect(JSON.stringify(payload)).not.toContain(OTHER);

    // The households are read with the caller's JWT, never with a service key.
    const rpcCall = mock.calls.find((call) => call.url.endsWith('/my_household_ids'));
    expect(rpcCall?.headers.get('Authorization')).toBe('Bearer user-jwt');
  });

  it('matches nothing in the library for a user without household', async () => {
    const { serve } = handler([]);
    const body = SearchTokenResponseSchema.parse(await (await serve(post('jwt'))).json());
    const rules = decodeJwt(body.token).payload.searchRules as Record<string, { filter?: string }>;
    expect(rules.exlibris_library?.filter).toBe(
      'household_id = "00000000-0000-0000-0000-000000000000"',
    );
  });

  it('rejects missing and invalid tokens', async () => {
    const missing = await handler(MINE).serve(post());
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({
      error: { code: 'unauthorized', message: 'Missing or invalid access token' },
    });
    expect((await handler(MINE, 401).serve(post('expired'))).status).toBe(401);
  });

  it('rejects other methods and a body with unknown fields', async () => {
    const { serve } = handler(MINE);
    const get = await serve(new Request('http://localhost/search-token'));
    expect(get.status).toBe(405);
    const withBody = await serve(
      new Request('http://localhost/search-token', {
        method: 'POST',
        headers: { Authorization: 'Bearer jwt' },
        body: JSON.stringify({ householdIds: [OTHER] }),
      }),
    );
    expect(withBody.status).toBe(400);
  });

  it('answers the CORS preflight', async () => {
    const response = await handler(MINE).serve(
      new Request('http://localhost/search-token', { method: 'OPTIONS' }),
    );
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });
});
