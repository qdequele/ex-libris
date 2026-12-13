// POST /functions/v1/refresh-catalogue — service only, see createRefreshCatalogueHandler. JWT
// verification at the gateway is off for this function (config.jsonc): the daily job
// authenticates with x-sync-secret.
import { requireEnv } from '../_shared/env.ts';
import { serveFunction } from '../_shared/http.ts';
import { MeiliClient } from '../_shared/meili.ts';
import { createRefreshCatalogueHandler } from './handler.ts';

Deno.serve(
  serveFunction('refresh-catalogue', (request) => {
    const env = requireEnv(
      (name) => Deno.env.get(name),
      [
        'SUPABASE_URL',
        'SUPABASE_ANON_KEY',
        'SUPABASE_SERVICE_ROLE_KEY',
        'MEILI_URL',
        'MEILI_TENANT_PARENT_KEY',
        'SYNC_LIBRARY_SECRET',
      ],
    );
    const handler = createRefreshCatalogueHandler({
      supabase: {
        url: env.SUPABASE_URL,
        anonKey: env.SUPABASE_ANON_KEY,
        serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
        fetch,
      },
      // Search only: the backend key has no `search` action.
      meili: new MeiliClient({ url: env.MEILI_URL, apiKey: env.MEILI_TENANT_PARENT_KEY, fetch }),
      syncSecret: env.SYNC_LIBRARY_SECRET,
    });
    return handler(request);
  }),
);
