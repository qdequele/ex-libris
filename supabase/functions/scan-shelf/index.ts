// POST /functions/v1/scan-shelf — see ScanShelfRequestSchema / ScanShelfResponseSchema in
// packages/shared and supabase/README.md ("Shelf scan").
import { requireEnv } from '../_shared/env.ts';
import { serveFunction } from '../_shared/http.ts';
import { MeiliClient } from '../_shared/meili.ts';
import { meiliCatalogue } from '../_shared/scan/pipeline.ts';
import { resolveModelFromEnv } from '../_shared/scan/resolve.ts';
import { createVisionProvider } from '../_shared/vision/index.ts';
import { createScanShelfHandler } from './handler.ts';

Deno.serve(
  serveFunction('scan-shelf', (request) => {
    const env = requireEnv(
      (name) => Deno.env.get(name),
      [
        'SUPABASE_URL',
        'SUPABASE_ANON_KEY',
        'SUPABASE_SERVICE_ROLE_KEY',
        'MEILI_URL',
        'MEILI_TENANT_PARENT_KEY',
      ],
    );
    const handler = createScanShelfHandler({
      supabase: {
        url: env.SUPABASE_URL,
        anonKey: env.SUPABASE_ANON_KEY,
        serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
        fetch,
      },
      vision: createVisionProvider((name) => Deno.env.get(name), fetch),
      // Catalogue search only needs the search action: the tenant parent key has it, the backend
      // key does not.
      catalogue: meiliCatalogue(
        new MeiliClient({ url: env.MEILI_URL, apiKey: env.MEILI_TENANT_PARENT_KEY, fetch }),
      ),
      resolve: (() => {
        const config = resolveModelFromEnv((name) => Deno.env.get(name));
        return config ? { ...config, fetch } : null;
      })(),
      waitUntil: (promise) => {
        if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(promise);
        else void promise;
      },
    });
    return handler(request);
  }),
);
