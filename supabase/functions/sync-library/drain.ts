import { LIBRARY_INDEX, LibraryDocSchema, type SyncLibraryResponse } from '@exlibris/shared';
import { z } from 'zod';
import { upstreamError } from '../_shared/errors.ts';
import { defaultSleep, type MeiliClient } from '../_shared/meili.ts';

/** The Postgres side of the drain (service-role RPCs of the library_sync migration). */
export interface OutboxStore {
  claim(limit: number, leaseSeconds: number): Promise<{ claimId: string; copyIds: string[] }>;
  documents(copyIds: string[]): Promise<unknown[]>;
  ack(claimId: string): Promise<number>;
  pending(householdIds: string[] | null): Promise<number>;
}

export interface DrainOptions {
  /** The caller's households (user call) or null (trigger: everything). */
  householdIds: string[] | null;
  /** Keep draining and polling until `pending` is 0 for `householdIds` or the budget is spent. */
  wait: boolean;
  /** Total time budget of the call. */
  budgetMs: number;
  batchSize?: number;
  leaseSeconds?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const LibraryDocsSchema = z.array(LibraryDocSchema);

/**
 * Drains the library outbox into Meilisearch: claim a batch of copies, read their documents,
 * upsert the existing ones and delete the missing ones (deleted copies), wait for the tasks,
 * then acknowledge. A batch whose tasks fail is not acknowledged and is retried when its lease
 * expires. Idempotent: documents are always rebuilt from the current Postgres state.
 */
export async function drainLibraryOutbox(
  store: OutboxStore,
  meili: MeiliClient,
  options: DrainOptions,
): Promise<SyncLibraryResponse> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const deadline = now() + options.budgetMs;
  const batchSize = options.batchSize ?? 500;
  const leaseSeconds = options.leaseSeconds ?? 60;
  let upserted = 0;
  let deleted = 0;

  for (;;) {
    while (now() < deadline) {
      const { claimId, copyIds } = await store.claim(batchSize, leaseSeconds);
      if (copyIds.length === 0) break;

      const parsed = LibraryDocsSchema.safeParse(await store.documents(copyIds));
      if (!parsed.success) {
        throw upstreamError(`Invalid library document: ${parsed.error.issues[0]?.message ?? ''}`);
      }
      const docs = parsed.data;
      const present = new Set(docs.map((doc) => doc.id));
      const gone = copyIds.filter((id) => !present.has(id));

      const tasks: number[] = [];
      if (docs.length > 0) tasks.push(await meili.addDocuments(LIBRARY_INDEX, docs));
      if (gone.length > 0) tasks.push(await meili.deleteDocuments(LIBRARY_INDEX, gone));
      await meili.waitForTasks(tasks, Math.max(deadline - now(), 1000), sleep);
      await store.ack(claimId);
      upserted += docs.length;
      deleted += gone.length;
    }

    const pending = await store.pending(options.householdIds);
    if (!options.wait || pending === 0 || now() >= deadline) {
      return { upserted, deleted, pending, timedOut: options.wait && pending > 0 };
    }
    // Rows held by another drain: wait for it to acknowledge, then claim what is left.
    await sleep(200);
  }
}
