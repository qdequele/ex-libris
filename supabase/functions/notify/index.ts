// POST /functions/v1/notify — service only, see createNotifyHandler. JWT verification at the
// gateway is off for this function (config.jsonc): the database authenticates with x-sync-secret.
import { optionalEnv, requireEnv } from '../_shared/env.ts';
import { serveFunction } from '../_shared/http.ts';
import { createNotifyHandler } from './handler.ts';

Deno.serve(
  serveFunction('notify', (request) => {
    const env = requireEnv(
      (name) => Deno.env.get(name),
      ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SYNC_LIBRARY_SECRET'],
    );
    const handler = createNotifyHandler({
      supabase: {
        url: env.SUPABASE_URL,
        anonKey: env.SUPABASE_ANON_KEY,
        serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
        fetch,
      },
      syncSecret: env.SYNC_LIBRARY_SECRET,
      expoAccessToken:
        optionalEnv((name) => Deno.env.get(name), 'EXPO_ACCESS_TOKEN', '') || undefined,
      fetch,
    });
    return handler(request);
  }),
);
