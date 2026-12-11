import { IsbnLookupRequestSchema } from '@exlibris/shared';
import { json, readBody, type Handler } from '../_shared/http.ts';
import { bearerToken, getUser, type SupabaseConfig } from '../_shared/supabase.ts';
import { lookupIsbn, type LookupDeps } from './lookup.ts';

export interface IsbnLookupDeps extends LookupDeps {
  supabase: SupabaseConfig;
}

export function createIsbnLookupHandler(deps: IsbnLookupDeps): Handler {
  return async (request) => {
    const accessToken = bearerToken(request);
    const body = await readBody(request, IsbnLookupRequestSchema);
    await getUser(deps.supabase, accessToken);
    return json(await lookupIsbn(deps, body.isbn));
  };
}
