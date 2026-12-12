import {
  BOOKS_INDEX,
  LEGACY_BOOKS_INDEX,
  LIBRARY_INDEX,
  libraryFilter,
  MEILI_KEYS,
  SearchTokenRequestSchema,
  type SearchTokenResponse,
} from '@exlibris/shared';
import { z } from 'zod';
import { upstreamError } from '../_shared/errors.ts';
import { json, readBody, type Handler } from '../_shared/http.ts';
import { bearerToken, getUser, rpc, type SupabaseConfig } from '../_shared/supabase.ts';
import { createTenantToken } from '../_shared/tenant-token.ts';

/** Ten minutes: a member removed from a library stops searching it soon after. */
export const TOKEN_TTL_SECONDS = 600;

export interface SearchTokenDeps {
  supabase: SupabaseConfig;
  /** Meilisearch URL returned to the app (`MEILI_PUBLIC_URL`). */
  meiliPublicUrl: string;
  /** Value of the tenant parent key (`MEILI_TENANT_PARENT_KEY`). */
  tenantParentKey: string;
  now?: () => Date;
}

const HouseholdIdsSchema = z.array(z.uuid());

/**
 * Issues a tenant token searching the catalogue (`exlibris_editions`, and `exlibris_books` for
 * older app builds) freely and `exlibris_library` restricted to
 * the copies of the caller's households and the copies lent to them (`borrower_household_id`,
 * set while a loan is active). The households come from Postgres with the caller's JWT (RLS), never
 * from the request.
 */
export function createSearchTokenHandler(deps: SearchTokenDeps): Handler {
  return async (request) => {
    const accessToken = bearerToken(request);
    await readBody(request, SearchTokenRequestSchema);
    await getUser(deps.supabase, accessToken);

    const raw = await rpc<unknown>(deps.supabase, 'my_household_ids', {}, { accessToken });
    const parsed = HouseholdIdsSchema.safeParse(raw ?? []);
    if (!parsed.success) throw upstreamError('Unexpected household ids from Postgres');
    const householdIds = parsed.data;

    const expiresAt = new Date((deps.now?.() ?? new Date()).getTime() + TOKEN_TTL_SECONDS * 1000);
    const token = await createTenantToken({
      apiKey: deps.tenantParentKey,
      apiKeyUid: MEILI_KEYS.tenantParent.uid,
      searchRules: {
        [BOOKS_INDEX]: {},
        // App builds released before the edition catalogue search the previous index.
        [LEGACY_BOOKS_INDEX]: {},
        [LIBRARY_INDEX]: { filter: libraryFilter(householdIds) },
      },
      expiresAt,
    });

    const body: SearchTokenResponse = {
      token,
      url: deps.meiliPublicUrl,
      expiresAt: expiresAt.toISOString(),
      indexes: { books: LEGACY_BOOKS_INDEX, library: LIBRARY_INDEX, editions: BOOKS_INDEX },
      householdIds,
    };
    return json(body);
  };
}
