import { readFileSync } from 'node:fs';
import { IsbnLookupResponseSchema, type BookDoc } from '@exlibris/shared';
import { describe, expect, it } from 'vitest';
import { serveFunction } from '../../functions/_shared/http.ts';
import { MeiliClient } from '../../functions/_shared/meili.ts';
import { createIsbnLookupHandler } from '../../functions/isbn-lookup/handler.ts';
import { LIMITS, lookupIsbn, type LookupDeps } from '../../functions/isbn-lookup/lookup.ts';
import { jsonResponse, mockFetch, type Route } from './mock-fetch.ts';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

const ISBN = '9782070360024';
const OL = 'https://openlibrary.test';
const GOOGLE = 'https://google.test/books/v1';
const MEILI = 'http://meili.test';

const indexedDoc: BookDoc = {
  key: 'OL7826547M',
  id: 'OL1186549W',
  edition_id: 'OL7826547M',
  title: "L'Étranger",
  subtitle: null,
  authors: ['Albert Camus'],
  first_publish_year: 1942,
  publish_year: 1972,
  languages: ['fre'],
  isbns: [ISBN],
  publisher: 'Gallimard',
  editions_count: 412,
  cover_id: 12345678,
  edition_score: 1_101_972,
  popularity: 0.98,
  thema: [],
  dewey: null,
  lcc: null,
};

interface Scenario {
  indexed?: BookDoc[];
  edition?: boolean;
  openLibrary?: boolean;
  google?: boolean;
  /** Existing catalogue document returned by GET /documents/:id. */
  existing?: unknown;
  /** Replace the Open Library edition and work fixtures. */
  editionBody?: unknown;
  workBody?: unknown;
}

function setup(scenario: Scenario) {
  const routes: Route[] = [
    {
      method: 'POST',
      url: /\/indexes\/exlibris_editions\/documents\/fetch$/,
      respond: () =>
        jsonResponse({ results: scenario.indexed ?? [], total: 0, limit: 1, offset: 0 }),
    },
    {
      url: /\/indexes\/exlibris_editions\/documents\/OL\d+[MW]$/,
      respond: () =>
        scenario.existing !== undefined
          ? jsonResponse(scenario.existing)
          : jsonResponse({ code: 'document_not_found' }, 404),
    },
    {
      method: 'POST',
      url: /\/indexes\/exlibris_editions\/documents\?/,
      respond: () => jsonResponse({ taskUid: 1 }, 202),
    },
    {
      method: 'PUT',
      url: /\/indexes\/exlibris_editions\/documents\?/,
      respond: () => jsonResponse({ taskUid: 2 }, 202),
    },
  ];
  if (scenario.edition) {
    routes.push({
      url: new RegExp(`^${OL}/isbn/${ISBN}\\.json$`),
      respond: () => jsonResponse(scenario.editionBody ?? fixture('ol-edition')),
    });
  }
  if (scenario.openLibrary) {
    routes.push(
      {
        url: new RegExp(`^${OL}/works/OL1186549W\\.json$`),
        respond: () => jsonResponse(scenario.workBody ?? fixture('ol-work')),
      },
      {
        url: new RegExp(`^${OL}/authors/OL124171A\\.json$`),
        respond: () => jsonResponse(fixture('ol-author')),
      },
    );
  }
  if (scenario.google) {
    routes.push({
      url: new RegExp(`^${GOOGLE}/volumes\\?q=isbn:${ISBN}`),
      respond: () => jsonResponse(fixture('google-volumes')),
    });
  } else {
    routes.push({
      url: new RegExp(`^${GOOGLE}/volumes`),
      respond: () => jsonResponse({ totalItems: 0 }),
    });
  }
  const mock = mockFetch(routes);
  const deps: LookupDeps = {
    meili: new MeiliClient({ url: MEILI, apiKey: 'backend-key', fetch: mock.fetch }),
    fetch: mock.fetch,
    openLibraryUrl: OL,
    googleBooksUrl: GOOGLE,
  };
  return { deps, mock };
}

describe('isbn-lookup', () => {
  it('answers from the index and still resolves the edition', async () => {
    const { deps, mock } = setup({ indexed: [indexedDoc], edition: true });
    const result = IsbnLookupResponseSchema.parse(await lookupIsbn(deps, '978-2-07-036002-4'));
    expect(result.source).toBe('index');
    expect(result.isbn).toBe(ISBN);
    expect(result.book?.id).toBe('OL1186549W');
    expect(result.editionId).toBe('OL7826547M');
    expect(result.metadata?.coverUrl).toContain('12345678');
    const fetchCall = mock.calls.find((call) => call.url.endsWith('/documents/fetch'));
    expect(fetchCall?.body).toMatchObject({ filter: `isbns = "${ISBN}"`, limit: 1 });
    expect(fetchCall?.headers.get('Authorization')).toBe('Bearer backend-key');
    // No write and no work lookup on an index hit.
    expect(mock.calls.some((call) => call.url.includes('/works/'))).toBe(false);
    expect(
      mock.calls.some((call) => call.method === 'PUT' || call.url.includes('documents?')),
    ).toBe(false);
  });

  it('answers with a work only the BnF describes, which Open Library does not know', async () => {
    const bnf: BookDoc = {
      ...indexedDoc,
      key: 'BNFcb45293987g',
      id: 'BNFc9fa3d05037c9d7aW',
      edition_id: null,
      cover_id: null,
    };
    const { deps, mock } = setup({ indexed: [bnf] });
    const result = IsbnLookupResponseSchema.parse(await lookupIsbn(deps, ISBN));
    expect(result.source).toBe('index');
    expect(result.book?.id).toBe('BNFc9fa3d05037c9d7aW');
    expect(result.editionId).toBeNull();
    expect(result.metadata).toMatchObject({ title: bnf.title, coverUrl: null });
    expect(mock.calls.some((call) => call.url.includes('/works/'))).toBe(false);
  });

  it('falls back to Open Library and adds the edition to the catalogue', async () => {
    const { deps, mock } = setup({ edition: true, openLibrary: true });
    const result = IsbnLookupResponseSchema.parse(await lookupIsbn(deps, '2070360024'));
    expect(result.source).toBe('openlibrary');
    expect(result.editionId).toBe('OL7826547M');
    expect(result.book).toMatchObject({
      id: 'OL1186549W',
      edition_id: 'OL7826547M',
      // The edition's own title and cover, not the work's.
      title: "L'étranger",
      authors: ['Albert Camus'],
      first_publish_year: 1942,
      publish_year: 1972,
      cover_id: 8231856,
    });
    const write = mock.calls.find(
      (call) => call.method === 'POST' && call.url.includes('/documents?primaryKey=key'),
    );
    expect(write?.body).toEqual([
      expect.objectContaining({
        key: 'OL7826547M',
        id: 'OL1186549W',
        // The ISBN-10 is normalised to the same ISBN-13.
        isbns: [ISBN],
        popularity: 0,
        editions_count: 1,
        // French, with a cover, 1972.
        edition_score: 1_101_972,
      }),
    ]);
  });

  it('only appends the ISBN to an edition already in the catalogue', async () => {
    const existing = { ...indexedDoc, isbns: ['9780000000002'] };
    const { deps, mock } = setup({ edition: true, openLibrary: true, existing });
    const result = await lookupIsbn(deps, ISBN);
    expect(result.source).toBe('openlibrary');
    expect(result.book?.editions_count).toBe(412);
    const update = mock.calls.find((call) => call.method === 'PUT');
    expect(update?.body).toEqual([{ key: 'OL7826547M', isbns: ['9780000000002', ISBN] }]);
    expect(
      mock.calls.some((call) => call.method === 'POST' && call.url.includes('documents?')),
    ).toBe(false);
  });

  it('only indexes the requested ISBN, not the other ISBNs an edition lists', async () => {
    const edition = fixture('ol-edition') as Record<string, unknown>;
    const { deps, mock } = setup({
      edition: true,
      openLibrary: true,
      editionBody: {
        ...edition,
        isbn_13: ['9782070360024', '9780306406157', '9781861972712'],
        isbn_10: ['0306406152'],
      },
    });
    await lookupIsbn(deps, ISBN);
    const write = mock.calls.find(
      (call) => call.method === 'POST' && call.url.includes('/documents?primaryKey=key'),
    );
    expect(write?.body).toEqual([expect.objectContaining({ isbns: [ISBN] })]);
  });

  it('appends only the requested ISBN to an existing edition, never its other fields', async () => {
    const edition = fixture('ol-edition') as Record<string, unknown>;
    const existing = { ...indexedDoc, isbns: ['9780000000002'] };
    const { deps, mock } = setup({
      edition: true,
      openLibrary: true,
      existing,
      editionBody: { ...edition, title: 'Vandalisé', isbn_13: [ISBN, '9780306406157'] },
      workBody: { key: '/works/OL1186549W', title: 'Vandalisé' },
    });
    const result = await lookupIsbn(deps, ISBN);
    expect(result.book?.title).toBe("L'Étranger");
    const writes = mock.calls.filter((call) => call.method !== 'GET' && call.url.includes('?'));
    expect(writes).toHaveLength(1);
    expect(writes[0]?.body).toEqual([{ key: 'OL7826547M', isbns: ['9780000000002', ISBN] }]);
  });

  it('leaves an existing catalogue document it cannot parse untouched', async () => {
    const { deps, mock } = setup({
      edition: true,
      openLibrary: true,
      existing: { key: 'OL7826547M', id: 'OL1186549W', title: 42 },
    });
    const result = await lookupIsbn(deps, ISBN);
    expect(result.source).toBe('openlibrary');
    expect(mock.calls.some((call) => call.method !== 'GET' && call.url.includes('?'))).toBe(false);
  });

  it('caps oversized Open Library fields before writing to the catalogue', async () => {
    const edition = fixture('ol-edition') as Record<string, unknown>;
    const { deps, mock } = setup({
      edition: true,
      openLibrary: true,
      editionBody: {
        ...edition,
        title: `  ${'T'.repeat(10_000)}  `,
        subtitle: 'S'.repeat(10_000),
        publishers: ['P'.repeat(10_000)],
        covers: [-1, 1e300],
        languages: [
          ...Array.from({ length: 50 }, (_, i) => ({
            key: `/languages/${String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26))}x`,
          })),
          { key: '/languages/<script>' },
        ],
      },
      workBody: {
        key: '/works/OL1186549W',
        title: 'Le titre de l’œuvre',
        authors: [{ author: { key: '/authors/OL124171A' } }],
        covers: [-1, 1e300, 12345678],
        first_publish_date: { year: 1942 },
      },
    });
    const result = IsbnLookupResponseSchema.parse(await lookupIsbn(deps, ISBN));
    const write = mock.calls.find(
      (call) => call.method === 'POST' && call.url.includes('/documents?primaryKey=key'),
    );
    const [doc] = write?.body as BookDoc[];
    expect(doc?.title).toHaveLength(LIMITS.title);
    expect(doc?.subtitle).toHaveLength(LIMITS.subtitle);
    expect(doc?.publisher).toHaveLength(LIMITS.publisher);
    expect(doc?.languages).toHaveLength(LIMITS.languages);
    expect(doc?.languages).not.toContain('<script>');
    expect(doc?.cover_id).toBe(12345678);
    expect(doc?.first_publish_year).toBe(1972);
    expect(result.book?.title).toHaveLength(LIMITS.title);
  });

  it('falls back to Google Books metadata when Open Library has no edition', async () => {
    const { deps } = setup({ google: true });
    const result = IsbnLookupResponseSchema.parse(await lookupIsbn(deps, ISBN));
    expect(result).toEqual({
      isbn: ISBN,
      source: 'googlebooks',
      book: null,
      editionId: null,
      metadata: {
        title: 'Un livre rare',
        subtitle: null,
        authors: ['Jeanne Dupont'],
        coverUrl: 'https://books.google.com/books/content?id=x&img=1',
        publishedYear: 2019,
      },
    });
  });

  it('returns source none for an unknown ISBN', async () => {
    const { deps } = setup({});
    expect(await lookupIsbn(deps, ISBN)).toEqual({
      isbn: ISBN,
      source: 'none',
      book: null,
      editionId: null,
      metadata: null,
    });
  });

  it('treats a slow Open Library as missing (timeout)', async () => {
    const { deps } = setup({ google: true });
    const slow: typeof fetch = (input, init) =>
      String(input).startsWith(OL)
        ? new Promise((_, reject) =>
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
          )
        : deps.fetch(input, init);
    const result = await lookupIsbn(
      { ...deps, fetch: slow, timeouts: { edition: 20, work: 20 } },
      ISBN,
    );
    expect(result.source).toBe('googlebooks');
    expect(result.editionId).toBeNull();
  });

  it('rejects an invalid ISBN with 400 invalid_isbn', async () => {
    const { deps, mock } = setup({});
    const serve = serveFunction(
      'isbn-lookup',
      createIsbnLookupHandler({
        ...deps,
        supabase: {
          url: 'http://kong:8000',
          anonKey: 'anon',
          fetch: async () => jsonResponse({ id: 'user-1' }),
        },
      }),
    );
    const response = await serve(
      new Request('http://localhost/isbn-lookup', {
        method: 'POST',
        headers: { Authorization: 'Bearer jwt' },
        body: JSON.stringify({ isbn: '9782070360025' }),
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_isbn' } });
    expect(mock.calls).toHaveLength(0);
  });
});
