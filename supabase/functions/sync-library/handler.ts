import { SyncLibraryRequestSchema } from '@exlibris/shared';
import { z } from 'zod';
import { upstreamError } from '../_shared/errors.ts';
import { json, readBody, type Handler } from '../_shared/http.ts';
import type { MeiliClient } from '../_shared/meili.ts';
import { bearerToken, getUser, rpc, type SupabaseConfig } from '../_shared/supabase.ts';
import { drainLibraryOutbox, type OutboxStore } from './drain.ts';

export interface SyncLibraryDeps {
  /** Needs `serviceRoleKey`: the drain reads every household's documents. */
  supabase: SupabaseConfig;
  meili: MeiliClient;
  /** `SYNC_LIBRARY_SECRET`, sent by the database trigger as `x-sync-secret`. */
  syncSecret: string;
  /** Time budget of a user call that waits (default 10 s) and of a trigger call (25 s). */
  userBudgetMs?: number;
  triggerBudgetMs?: number;
}

// `z.guid()`: any UUID-shaped id, as Postgres accepts (an RFC-only check would reject the whole
// batch after it was leased).
const ClaimSchema = z.array(z.object({ claim_id: z.guid(), copy_ids: z.array(z.guid()) }));
const DocumentRowsSchema = z.array(
  z.object({ copy_id: z.guid(), document: z.unknown(), error: z.string().nullable() }),
);

export function outboxStore(supabase: SupabaseConfig): OutboxStore {
  return {
    async claim(limit, leaseSeconds) {
      const rows = ClaimSchema.safeParse(
        await rpc(
          supabase,
          'sync_library_claim',
          { p_limit: limit, p_lease_seconds: leaseSeconds },
          'service_role',
        ),
      );
      const row = rows.success ? rows.data[0] : undefined;
      if (!row) throw upstreamError('Unexpected answer of sync_library_claim');
      return { claimId: row.claim_id, copyIds: row.copy_ids };
    },
    async documents(copyIds) {
      const rows = DocumentRowsSchema.safeParse(
        await rpc(supabase, 'sync_library_documents', { p_copy_ids: copyIds }, 'service_role'),
      );
      if (!rows.success) throw upstreamError('Unexpected answer of sync_library_documents');
      return rows.data.map((row) => ({
        copyId: row.copy_id,
        document: row.document ?? null,
        error: row.error,
      }));
    },
    async deadLetter(claimId, entries) {
      return rpc<number>(
        supabase,
        'sync_library_dead_letter',
        {
          p_claim_id: claimId,
          p_entries: entries.map((entry) => ({ copy_id: entry.copyId, reason: entry.reason })),
        },
        'service_role',
      );
    },
    async ack(claimId) {
      return rpc<number>(supabase, 'sync_library_ack', { p_claim_id: claimId }, 'service_role');
    },
    async pending(householdIds) {
      return rpc<number>(
        supabase,
        'sync_library_pending',
        { p_household_ids: householdIds },
        'service_role',
      );
    },
  };
}

/** Constant-time comparison of two strings. */
function sameSecret(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/**
 * Two callers:
 * - the database trigger (`x-sync-secret`): drains everything once, no waiting;
 * - a signed-in user (the app, right after a write): drains, then waits until the outbox holds
 *   nothing for the user's households (unless `wait: false`), so a search that follows sees the
 *   write.
 */
export function createSyncLibraryHandler(deps: SyncLibraryDeps): Handler {
  const store = outboxStore(deps.supabase);
  return async (request) => {
    const secret = request.headers.get('x-sync-secret');
    if (secret !== null && sameSecret(secret, deps.syncSecret)) {
      await readBody(request, SyncLibraryRequestSchema);
      const result = await drainLibraryOutbox(store, deps.meili, {
        householdIds: null,
        wait: false,
        budgetMs: deps.triggerBudgetMs ?? 25_000,
      });
      return json(result);
    }

    const accessToken = bearerToken(request);
    const body = await readBody(request, SyncLibraryRequestSchema);
    await getUser(deps.supabase, accessToken);
    const householdIds = await rpc<string[]>(
      deps.supabase,
      'my_household_ids',
      {},
      { accessToken },
    );
    const result = await drainLibraryOutbox(store, deps.meili, {
      householdIds: householdIds ?? [],
      wait: body.wait ?? true,
      budgetMs: deps.userBudgetMs ?? 10_000,
    });
    return json(result);
  };
}
