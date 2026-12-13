import { describe, expect, it } from 'vitest';
import { createCoverHandler, MISS_TTL_MS } from '../../functions/cover/handler.ts';
import { jsonResponse, mockFetch, type Route } from './mock-fetch.ts';

const NOW = new Date('2026-12-14T12:00:00Z');
const JPEG = new Uint8Array(5000).fill(7);

function image(bytes = JPEG, type = 'image/jpeg'): Response {
  return new Response(bytes, { status: 200, headers: { 'Content-Type': type } });
}

function setup(options: { misses?: unknown[]; source?: Route['respond']; upload?: number } = {}) {
  const supabase = mockFetch([
    {
      url: /\/rest\/v1\/cover_misses\?path=eq\./,
      respond: () => jsonResponse(options.misses ?? []),
    },
    {
      method: 'POST',
      url: /\/rest\/v1\/cover_misses\?on_conflict=path$/,
      respond: () => new Response(null, { status: 201 }),
    },
    {
      method: 'POST',
      url: /\/storage\/v1\/object\/catalogue-covers\//,
      respond: () => new Response('{}', { status: options.upload ?? 200 }),
    },
  ]);
  const sources = mockFetch([
    { url: /covers\.openlibrary\.org/, respond: options.source ?? (() => image()) },
  ]);
  const handler = createCoverHandler({
    supabase: {
      url: 'http://kong:8000',
      anonKey: 'anon',
      serviceRoleKey: 'service',
      fetch: supabase.fetch,
    },
    sourceFetch: sources.fetch,
    now: () => NOW,
  });
  const get = (path: string, method = 'GET') =>
    handler(new Request(`http://localhost/functions/v1/cover/${path}`, { method }));
  return { get, supabase, sources };
}

describe('cover function', () => {
  it('fetches a cover, stores it in the bucket and returns it', async () => {
    const { get, supabase, sources } = setup();
    const response = await get('id/12345/M');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/jpeg');
    expect(response.headers.get('Cache-Control')).toContain('immutable');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(JPEG);
    expect(sources.calls[0]?.url).toBe(
      'https://covers.openlibrary.org/b/id/12345-M.jpg?default=false',
    );
    const upload = supabase.calls.find((c) => c.url.includes('/storage/'));
    expect(upload?.url).toBe('http://kong:8000/storage/v1/object/catalogue-covers/id/12345-M.jpg');
    expect(upload?.headers.get('x-upsert')).toBe('true');
    expect(upload?.headers.get('Authorization')).toBe('Bearer service');
  });

  it('asks Open Library by ISBN', async () => {
    const { get, sources } = setup();
    expect((await get('isbn/9782070612758/L')).status).toBe(200);
    expect(sources.calls[0]?.url).toBe(
      'https://covers.openlibrary.org/b/isbn/9782070612758-L.jpg?default=false',
    );
  });

  it('remembers a cover no source has, and answers 404 without asking again', async () => {
    const missing = setup({ source: () => new Response('not found', { status: 404 }) });
    expect((await missing.get('isbn/9782070612758/M')).status).toBe(404);
    const miss = missing.supabase.calls.find(
      (c) => c.method === 'POST' && c.url.includes('cover_misses'),
    );
    expect(miss?.body).toEqual({ path: 'isbn/9782070612758-M.jpg', checked_at: NOW.toISOString() });
    expect(missing.supabase.calls.some((c) => c.url.includes('/storage/'))).toBe(false);

    const recent = setup({
      misses: [{ checked_at: new Date(NOW.getTime() - 1000).toISOString() }],
    });
    expect((await recent.get('isbn/9782070612758/M')).status).toBe(404);
    expect(recent.sources.calls).toHaveLength(0);

    const old = setup({
      misses: [{ checked_at: new Date(NOW.getTime() - MISS_TTL_MS - 1).toISOString() }],
    });
    expect((await old.get('isbn/9782070612758/M')).status).toBe(200);
  });

  it('treats a placeholder pixel or a non-image as a miss', async () => {
    const pixel = setup({ source: () => image(new Uint8Array(43), 'image/gif') });
    expect((await pixel.get('id/1/M')).status).toBe(404);
    const html = setup({
      source: () =>
        new Response('<html>'.repeat(500), { headers: { 'Content-Type': 'text/html' } }),
    });
    expect((await html.get('id/1/M')).status).toBe(404);
  });

  it('does not remember a source failure', async () => {
    const { get, supabase } = setup({ source: () => new Response('busy', { status: 503 }) });
    expect((await get('id/1/M')).status).toBe(502);
    expect(supabase.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('still returns the cover when Storage refuses it', async () => {
    const { get } = setup({ upload: 500 });
    expect((await get('id/1/L')).status).toBe(200);
  });

  it('refuses bad paths and methods', async () => {
    const { get, sources } = setup();
    expect((await get('isbn/9782070612759/M')).status).toBe(400);
    expect((await get('id/12/S')).status).toBe(400);
    expect((await get('id/12/M', 'POST')).status).toBe(405);
    expect(sources.calls).toHaveLength(0);
  });
});
