// POST /functions/v1/isbn-lookup — see IsbnLookupRequestSchema / IsbnLookupResponseSchema in
// packages/shared.
import { optionalEnv, requireEnv } from '../_shared/env.ts';
import { serveFunction } from '../_shared/http.ts';
import { MeiliClient } from '../_shared/meili.ts';
import { createIsbnLookupHandler } from './handler.ts';

Deno.serve(
  serveFunction('isbn-lookup', (request) => {
    const env = requireEnv(
      (name) => Deno.env.get(name),
      ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'MEILI_URL', 'MEILI_BACKEND_KEY'],
    );
    const handler = createIsbnLookupHandler({
      supabase: { url: env.SUPABASE_URL, anonKey: env.SUPABASE_ANON_KEY, fetch },
      meili: new MeiliClient({ url: env.MEILI_URL, apiKey: env.MEILI_BACKEND_KEY, fetch }),
      fetch,
      openLibraryUrl: optionalEnv(
        (name) => Deno.env.get(name),
        'OPENLIBRARY_URL',
        'https://openlibrary.org',
      ),
      googleBooksUrl: optionalEnv(
        (name) => Deno.env.get(name),
        'GOOGLE_BOOKS_URL',
        'https://www.googleapis.com/books/v1',
      ),
      googleBooksApiKey: Deno.env.get('GOOGLE_BOOKS_API_KEY') || undefined,
    });
    return handler(request);
  }),
);
