import { readFileSync } from 'node:fs';
import { IsbnLookupResponseSchema, type BookDoc } from '@exlibris/shared';
import { describe, expect, it } from 'vitest';
import { serveFunction } from '../../functions/_shared/http.ts';
import { MeiliClient } from '../../functions/_shared/meili.ts';
import { createIsbnLookupHandler } from '../../functions/isbn-lookup/handler.ts';
import { lookupIsbn, type LookupDeps } from '../../functions/isbn-lookup/lookup.ts';
import { jsonResponse, mockFetch, type Route } from './mock-fetch.ts';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

const ISBN = '9782070360024';
const OL = 'https://openlibrary.test';
const GOOGLE = 'https://google.test/books/v1';
const MEILI = 'http://meili.test';

const indexedDoc: BookDoc = {
  id: 'OL1186549W',
  title: "L'Étranger",
  subtitle: null,
  authors: ['Albert Camus'],
  first_publish_year: 1942,
  languages: ['fre'],
  isbns: [ISBN],
  editions_count: 412,
  cover_id: 12345678,
  subjects: ['Fiction'],
  popularity: 0.98,
};

interface Scenario {
  indexed?: BookDoc[];
  edition?: boolean;
  openLibrary?: boolean;
  google?: boolean;
  /** Existing catalogue document returned by GET /documents/:id. */
  existing?: BookDoc;
}

function setup(scenario: Scenario) {
  const routes: Route[] = [
    {
      method: 'POST',
      url: /\/indexes\/exlibris_books\/documents\/fetch$/,
      respond: () =>
        jsonResponse({ results: scenario.indexed ?? [], total: 0, limit: 1, offset: 0 }),
    },
    {
      url: /\/indexes\/exlibris_books\/documents\/OL\d+W$/,
      respond: () =>
        scenario.existing
          ? jsonResponse(scenario.existing)
          : jsonResponse({ code: 'document_not_found' }, 404),
    },
    {
      method: 'POST',
      url: /\/indexes\/exlibris_books\/documents\?/,
      respond: () => jsonResponse({ taskUid: 1 }, 202),
    },
    {
      method: 'PUT',
      url: /\/indexes\/exlibris_books\/documents\?/,
      respond: () => jsonResponse({ taskUid: 2 }, 202),
    },
  ];
  if (scenario.edition) {
    routes.push({
      url: new RegExp(`^${OL}/isbn/${ISBN}\\.json$`),
      respond: () => jsonResponse(fixture('ol-edition')),
    });
  }
  if (scenario.openLibrary) {
    routes.push(
      {
        url: new RegExp(`^${OL}/works/OL1186549W\\.json$`),
        respond: () => jsonResponse(fixture('ol-work')),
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

  it('falls back to Open Library and adds the work to the catalogue', async () => {
    const { deps, mock } = setup({ edition: true, openLibrary: true });
    const result = IsbnLookupResponseSchema.parse(await lookupIsbn(deps, '2070360024'));
    expect(result.source).toBe('openlibrary');
    expect(result.editionId).toBe('OL7826547M');
    expect(result.book).toMatchObject({
      id: 'OL1186549W',
      title: "L'Étranger",
      authors: ['Albert Camus'],
      first_publish_year: 1942,
      cover_id: 12345678,
    });
    const write = mock.calls.find(
      (call) => call.method === 'POST' && call.url.includes('/documents?primaryKey=id'),
    );
    expect(write?.body).toEqual([
      expect.objectContaining({
        id: 'OL1186549W',
        // The ISBN-10 is normalised to the same ISBN-13.
        isbns: [ISBN],
        popularity: 0,
        editions_count: 1,
      }),
    ]);
  });

  it('only appends the ISBN to a work already in the catalogue', async () => {
    const existing = { ...indexedDoc, isbns: ['9780000000002'] };
    const { deps, mock } = setup({ edition: true, openLibrary: true, existing });
    const result = await lookupIsbn(deps, ISBN);
    expect(result.source).toBe('openlibrary');
    expect(result.book?.editions_count).toBe(412);
    const update = mock.calls.find((call) => call.method === 'PUT');
    expect(update?.body).toEqual([{ id: 'OL1186549W', isbns: ['9780000000002', ISBN] }]);
    expect(
      mock.calls.some((call) => call.method === 'POST' && call.url.includes('documents?')),
    ).toBe(false);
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
