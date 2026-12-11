// POST /functions/v1/photo-search — see PhotoSearchRequestSchema / PhotoSearchResponseSchema in
// packages/shared and supabase/README.md ("Photo search").
import { requireEnv } from '../_shared/env.ts';
import { serveFunction } from '../_shared/http.ts';
import { MeiliClient } from '../_shared/meili.ts';
import { meiliCatalogue } from '../_shared/scan/pipeline.ts';
import { createVisionProvider } from '../_shared/vision/index.ts';
import { createPhotoSearchHandler } from './handler.ts';

Deno.serve(
  serveFunction('photo-search', (request) => {
    const env = requireEnv(
      (name) => Deno.env.get(name),
      ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'MEILI_URL', 'MEILI_TENANT_PARENT_KEY'],
    );
    const handler = createPhotoSearchHandler({
      supabase: { url: env.SUPABASE_URL, anonKey: env.SUPABASE_ANON_KEY, fetch },
      vision: createVisionProvider((name) => Deno.env.get(name), fetch),
      catalogue: meiliCatalogue(
        new MeiliClient({ url: env.MEILI_URL, apiKey: env.MEILI_TENANT_PARENT_KEY, fetch }),
      ),
    });
    return handler(request);
  }),
);
