// POST /functions/v1/sync-library — see SyncLibraryRequestSchema / SyncLibraryResponseSchema in
// packages/shared. JWT verification at the gateway is off for this function (config.jsonc): the
// database trigger authenticates with x-sync-secret, users are checked here.
import { requireEnv } from '../_shared/env.ts';
import { serveFunction } from '../_shared/http.ts';
import { MeiliClient } from '../_shared/meili.ts';
import { createSyncLibraryHandler } from './handler.ts';

Deno.serve(
  serveFunction('sync-library', (request) => {
    const env = requireEnv(
      (name) => Deno.env.get(name),
      [
        'SUPABASE_URL',
        'SUPABASE_ANON_KEY',
        'SUPABASE_SERVICE_ROLE_KEY',
        'MEILI_URL',
        'MEILI_BACKEND_KEY',
        'SYNC_LIBRARY_SECRET',
      ],
    );
    const handler = createSyncLibraryHandler({
      supabase: {
        url: env.SUPABASE_URL,
        anonKey: env.SUPABASE_ANON_KEY,
        serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
        fetch,
      },
      meili: new MeiliClient({ url: env.MEILI_URL, apiKey: env.MEILI_BACKEND_KEY, fetch }),
      syncSecret: env.SYNC_LIBRARY_SECRET,
    });
    return handler(request);
  }),
);
