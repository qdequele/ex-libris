import {
  LIBRARY_INDEX,
  LibraryDocSchema,
  type LibraryDoc,
  type SyncLibraryResponse,
} from '@exlibris/shared';
import type { z } from 'zod';
import { defaultSleep, type MeiliClient } from '../_shared/meili.ts';

/**
 * A copy of a claim as read by `sync_library_documents`: its document, or the reason it could not
 * be built. A claimed copy without a row no longer exists.
 */
export interface DocumentRow {
  copyId: string;
  document: unknown;
  error: string | null;
}

export interface DeadLetter {
  copyId: string;
  /** An error code, never document content. */
  reason: string;
}

/** The Postgres side of the drain (service-role RPCs of the library sync migrations). */
export interface OutboxStore {
  claim(limit: number, leaseSeconds: number): Promise<{ claimId: string; copyIds: string[] }>;
  documents(copyIds: string[]): Promise<DocumentRow[]>;
  /** Moves the rows of these copies out of the claim, into the dead letters. */
  deadLetter(claimId: string, entries: DeadLetter[]): Promise<number>;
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
  /** Where dead letters are reported (default `console.warn`). */
  warn?: (message: string) => void;
}

/** Path and code of the first validation issue: says what is wrong without the values. */
function issueReason(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'invalid_document';
  const path = issue.path.map(String).join('.') || '(root)';
  return `invalid_document:${path} ${issue.code}`;
}

/**
 * Splits the rows of a batch: valid documents are pushed, the others are dead-lettered. A copy
 * whose document cannot be built or does not match `LibraryDocSchema` must never block the
 * healthy ones (they are claimed oldest first, so a poison copy would be in every batch).
 */
export function sortDocuments(
  copyIds: readonly string[],
  rows: readonly DocumentRow[],
): { docs: LibraryDoc[]; gone: string[]; dead: DeadLetter[] } {
  const docs: LibraryDoc[] = [];
  const dead: DeadLetter[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    seen.add(row.copyId);
    if (row.error !== null || row.document === null) {
      dead.push({ copyId: row.copyId, reason: row.error ?? 'build_failed' });
      continue;
    }
    const parsed = LibraryDocSchema.safeParse(row.document);
    if (!parsed.success) {
      dead.push({ copyId: row.copyId, reason: issueReason(parsed.error) });
    } else if (parsed.data.id !== row.copyId) {
      dead.push({ copyId: row.copyId, reason: 'invalid_document:id mismatch' });
    } else {
      docs.push(parsed.data);
    }
  }
  return { docs, gone: copyIds.filter((id) => !seen.has(id)), dead };
}

/**
 * Drains the library outbox into Meilisearch: claim a batch of copies, read their documents,
 * upsert the valid ones, delete the missing ones (deleted copies), wait for the tasks, move the
 * copies whose document is invalid to the dead letters, then acknowledge the rest. A batch whose
 * tasks fail is not acknowledged and is retried when its lease expires (pg_cron wakes the drain
 * every minute while rows wait). Idempotent: documents are always rebuilt from the current
 * Postgres state.
 */
export async function drainLibraryOutbox(
  store: OutboxStore,
  meili: MeiliClient,
  options: DrainOptions,
): Promise<SyncLibraryResponse> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const deadline = now() + options.budgetMs;
  const batchSize = options.batchSize ?? 500;
  const leaseSeconds = options.leaseSeconds ?? 60;
  let upserted = 0;
  let deleted = 0;

  for (;;) {
    while (now() < deadline) {
      const { claimId, copyIds } = await store.claim(batchSize, leaseSeconds);
      if (copyIds.length === 0) break;

      const { docs, gone, dead } = sortDocuments(copyIds, await store.documents(copyIds));

      const tasks: number[] = [];
      if (docs.length > 0) tasks.push(await meili.addDocuments(LIBRARY_INDEX, docs));
      if (gone.length > 0) tasks.push(await meili.deleteDocuments(LIBRARY_INDEX, gone));
      await meili.waitForTasks(tasks, Math.max(deadline - now(), 1000), sleep);
      if (dead.length > 0) {
        await store.deadLetter(claimId, dead);
        for (const entry of dead) {
          warn(`[sync-library] dead-lettered copy ${entry.copyId}: ${entry.reason}`);
        }
      }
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
