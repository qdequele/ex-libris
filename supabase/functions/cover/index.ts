// GET /functions/v1/cover/{id|isbn}/{value}/{M|L} — fills the cover cache, see
// createCoverHandler. JWT verification at the gateway is off for this function (config.jsonc):
// images load without headers, and the function only fetches catalogue covers that anyone can
// already fetch from their source.
import { requireEnv } from '../_shared/env.ts';
import { toHttpError } from '../_shared/errors.ts';
import { createCoverHandler } from './handler.ts';

Deno.serve(async (request) => {
  try {
    const env = requireEnv(
      (name) => Deno.env.get(name),
      ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY'],
    );
    const handler = createCoverHandler({
      supabase: {
        url: env.SUPABASE_URL,
        anonKey: env.SUPABASE_ANON_KEY,
        serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
        fetch,
      },
    });
    return await handler(request);
  } catch (error) {
    const httpError = toHttpError(error, 'cover');
    return new Response(null, { status: httpError.status });
  }
});
