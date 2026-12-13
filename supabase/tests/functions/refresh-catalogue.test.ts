import type { BookDoc, RefreshCopy } from '@exlibris/shared';
import { describe, expect, it } from 'vitest';
import { serveFunction } from '../../functions/_shared/http.ts';
import { MeiliClient } from '../../functions/_shared/meili.ts';
import { createRefreshCatalogueHandler } from '../../functions/refresh-catalogue/handler.ts';
import { jsonResponse, mockFetch, type Route } from './mock-fetch.ts';

const SUPABASE = 'http://supabase.test';
const MEILI = 'http://meili.test';
const SECRET = 'sync-secret';

const edition: BookDoc = {
  key: 'OL7826547M',
  id: 'OL1186549W',
  edition_id: 'OL7826547M',
  title: "L'Étranger",
  subtitle: null,
  authors: ['Albert Camus'],
  first_publish_year: 1942,
  publish_year: 1972,
  languages: ['fre'],
  isbns: ['9782070360024'],
  publisher: 'Gallimard',
  editions_count: 412,
  cover_id: 12345678,
  edition_score: 1,
  popularity: 0.98,
  thema: [],
  dewey: null,
  lcc: null,
};

const copy = (overrides: Partial<RefreshCopy>): RefreshCopy => ({
  copy_id: '00000000-0000-4000-8000-000000000001',
  ol_work_id: null,
  isbn: null,
  title: 'Un livre',
  authors: [],
  custom: true,
  ...overrides,
});

interface Scenario {
  copies: RefreshCopy[];
  /** Hits of the editions search (cover lookup). */
  editions?: Partial<BookDoc>[];
  /** Documents of the ISBN filter. */
  byIsbn?: BookDoc[];
  /** Hits of each title search. */
  titleHits?: unknown[];
  failIsbn?: boolean;
}

function setup(scenario: Scenario) {
  const routes: Route[] = [
    {
      method: 'POST',
      url: /\/rest\/v1\/rpc\/catalogue_refresh_claim$/,
      respond: () => jsonResponse(scenario.copies),
    },
    {
      method: 'POST',
      url: /\/rest\/v1\/rpc\/catalogue_set_cover$/,
      respond: () => jsonResponse(true),
    },
    {
      method: 'POST',
      url: /\/rest\/v1\/rpc\/catalogue_link_copy$/,
      respond: () => jsonResponse(1),
    },
    {
      method: 'POST',
      url: /\/rest\/v1\/rpc\/catalogue_suggest$/,
      respond: () => jsonResponse(true),
    },
    {
      method: 'POST',
      url: /\/multi-search$/,
      respond: ({ body }) => {
        const queries = (body as { queries: { filter?: string }[] }).queries;
        if (scenario.failIsbn && queries.some((query) => query.filter?.startsWith('isbns'))) {
          return new Response('boom', { status: 500 });
        }
        const hitsOf = (filter: string | undefined) =>
          filter?.startsWith('isbns')
            ? (scenario.byIsbn ?? [])
            : filter
              ? (scenario.editions ?? [])
              : (scenario.titleHits ?? []);
        return jsonResponse({
          results: queries.map((query) => ({
            indexUid: 'exlibris_editions',
            hits: hitsOf(query.filter),
          })),
        });
      },
    },
  ];
  const mock = mockFetch(routes);
  const logs: string[] = [];
  const handler = serveFunction(
    'refresh-catalogue',
    createRefreshCatalogueHandler({
      supabase: { url: SUPABASE, anonKey: 'anon', serviceRoleKey: 'service', fetch: mock.fetch },
      meili: new MeiliClient({ url: MEILI, apiKey: 'backend', fetch: mock.fetch }),
      syncSecret: SECRET,
      log: (message) => logs.push(message),
    }),
  );
  const call = (secret: string | null = SECRET) =>
    handler(
      new Request('http://functions.test/refresh-catalogue', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(secret ? { 'x-sync-secret': secret } : {}),
        },
        body: '{}',
      }),
    );
  const rpcBody = (name: string) =>
    mock.calls.filter((c) => c.url.endsWith(`/rpc/${name}`)).map((c) => c.body);
  return { call, rpcBody, mock, logs };
}

describe('refresh-catalogue', () => {
  it('refuses a caller without the secret', async () => {
    const { call, mock } = setup({ copies: [] });
    expect((await call(null)).status).toBe(401);
    expect((await call('wrong')).status).toBe(401);
    expect(mock.calls).toHaveLength(0);
  });

  it('gives a catalogue copy the cover of its own edition', async () => {
    const { call, rpcBody } = setup({
      copies: [
        copy({ custom: false, ol_work_id: 'OL1W', isbn: '978-2-07-036002-4', title: 'Germinal' }),
      ],
      editions: [
        { edition_id: 'OL1M', isbns: ['9780000000002'], cover_id: 11 },
        { edition_id: 'OL2M', isbns: ['9782070360024'], cover_id: 22 },
      ],
    });
    const response = await call();
    expect(await response.json()).toEqual({
      checked: 1,
      covers: 1,
      linked: 0,
      suggested: 0,
      failed: 0,
    });
    expect(rpcBody('catalogue_set_cover')).toEqual([
      {
        p_copy_id: '00000000-0000-4000-8000-000000000001',
        p_cover_url: 'https://covers.openlibrary.org/b/id/22-M.jpg',
      },
    ]);
  });

  it('leaves a copy alone when no edition has a cover', async () => {
    const { call, rpcBody } = setup({
      copies: [copy({ custom: false, ol_work_id: 'OL1W' })],
      editions: [{ edition_id: 'OL1M', isbns: [], cover_id: null }],
    });
    expect(await (await call()).json()).toMatchObject({ checked: 1, covers: 0 });
    expect(rpcBody('catalogue_set_cover')).toEqual([]);
  });

  it('links a custom book found by its ISBN, without a title search', async () => {
    const { call, rpcBody, mock } = setup({
      copies: [copy({ isbn: '9782070360024', title: "L'etranger", authors: ['Camus'] })],
      byIsbn: [edition],
    });
    expect(await (await call()).json()).toMatchObject({ checked: 1, linked: 1 });
    expect(rpcBody('catalogue_link_copy')).toEqual([
      {
        p_copy_id: '00000000-0000-4000-8000-000000000001',
        p_ol_work_id: 'OL1186549W',
        p_ol_edition_id: 'OL7826547M',
        p_isbn: '9782070360024',
        p_title: "L'Étranger",
        p_authors: ['Albert Camus'],
        p_cover_url: 'https://covers.openlibrary.org/b/id/12345678-M.jpg',
      },
    ]);
    // One search, the ISBN filter: no title search.
    expect(mock.calls.filter((c) => c.url.endsWith('/multi-search'))).toHaveLength(1);
  });

  it('suggests a title and author match', async () => {
    const { call, rpcBody } = setup({
      copies: [copy({ title: "L'Étranger", authors: ['Albert Camus'] })],
      titleHits: [
        {
          id: 'OL1186549W',
          edition_id: 'OL7826547M',
          title: "L'Étranger",
          subtitle: null,
          authors: ['Albert Camus'],
          isbns: ['9782070360024'],
          cover_id: 5,
          first_publish_year: 1942,
          editions_count: 412,
          _rankingScore: 0.97,
        },
      ],
    });
    expect(await (await call()).json()).toMatchObject({ checked: 1, suggested: 1, linked: 0 });
    expect(rpcBody('catalogue_suggest')).toMatchObject([
      { p_ol_work_id: 'OL1186549W', p_ol_edition_id: 'OL7826547M', p_isbn: '9782070360024' },
    ]);
  });

  it('does not search a custom book without an author', async () => {
    const { call, mock } = setup({ copies: [copy({ title: "L'Étranger" })] });
    expect(await (await call()).json()).toMatchObject({ checked: 1, suggested: 0 });
    expect(mock.calls.filter((c) => c.url.endsWith('/multi-search'))).toHaveLength(0);
  });

  it('counts a failing copy and carries on', async () => {
    const { call, logs } = setup({
      copies: [
        copy({ isbn: '9782070360024' }),
        copy({
          copy_id: '00000000-0000-4000-8000-000000000002',
          custom: false,
          ol_work_id: 'OL1W',
        }),
      ],
      failIsbn: true,
      editions: [{ edition_id: 'OL1M', isbns: [], cover_id: 3 }],
    });
    expect(await (await call()).json()).toEqual({
      checked: 2,
      covers: 1,
      linked: 0,
      suggested: 0,
      failed: 1,
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('00000000-0000-4000-8000-000000000001');
  });
});
