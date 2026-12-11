// POST /functions/v1/search-token — see SearchTokenResponseSchema in packages/shared.
import { requireEnv } from '../_shared/env.ts';
import { serveFunction } from '../_shared/http.ts';
import { createSearchTokenHandler } from './handler.ts';

Deno.serve(
  serveFunction('search-token', (request) => {
    const env = requireEnv(
      (name) => Deno.env.get(name),
      ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'MEILI_PUBLIC_URL', 'MEILI_TENANT_PARENT_KEY'],
    );
    const handler = createSearchTokenHandler({
      supabase: { url: env.SUPABASE_URL, anonKey: env.SUPABASE_ANON_KEY, fetch },
      meiliPublicUrl: env.MEILI_PUBLIC_URL,
      tenantParentKey: env.MEILI_TENANT_PARENT_KEY,
    });
    return handler(request);
  }),
);
