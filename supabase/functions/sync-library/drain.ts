import {
  LIBRARY_INDEX,
  LibraryDocSchema,
  type LibraryDoc,
  type SyncLibraryResponse,
} from '@exlibris/shared';
import type { z } from 'zod';
import { defaultSleep, type MeiliClient } from '../_shared/meili.ts';

/**
 * A document of a claimed copy as read by `sync_library_documents` (its owner document, then its
 * borrower document while lent to a library), or the reason the copy's documents could not be
 * built. A claimed copy without any row no longer exists.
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
 * Splits the rows of a batch: valid documents are pushed, the copies with an invalid one are
 * dead-lettered (all their documents are left out). A copy whose document cannot be built or does
 * not match `LibraryDocSchema` must never block the healthy ones (they are claimed oldest first,
 * so a poison copy would be in every batch). `synced` are the copies whose documents are pushed.
 */
export function sortDocuments(
  copyIds: readonly string[],
  rows: readonly DocumentRow[],
): { docs: LibraryDoc[]; gone: string[]; dead: DeadLetter[]; synced: string[] } {
  const byCopy = new Map<string, LibraryDoc[]>();
  const dead = new Map<string, string>();
  for (const row of rows) {
    if (!byCopy.has(row.copyId)) byCopy.set(row.copyId, []);
    if (dead.has(row.copyId)) continue;
    if (row.error !== null || row.document === null) {
      dead.set(row.copyId, row.error ?? 'build_failed');
      continue;
    }
    const parsed = LibraryDocSchema.safeParse(row.document);
    if (!parsed.success) {
      dead.set(row.copyId, issueReason(parsed.error));
      continue;
    }
    const doc = parsed.data;
    const owner = (doc.doc_kind ?? 'owner') === 'owner';
    if ((doc.copy_id ?? doc.id) !== row.copyId || (owner && doc.id !== row.copyId)) {
      dead.set(row.copyId, 'invalid_document:id mismatch');
    } else {
      byCopy.get(row.copyId)!.push(doc);
    }
  }
  const synced = [...byCopy.keys()].filter((id) => !dead.has(id));
  return {
    docs: synced.flatMap((id) => byCopy.get(id)!),
    gone: copyIds.filter((id) => !byCopy.has(id)),
    dead: [...dead].map(([copyId, reason]) => ({ copyId, reason })),
    synced,
  };
}

/** Borrower documents of the given copies (deleted before their current ones are written). */
export function borrowerDocsFilter(copyIds: readonly string[]): string {
  return `copy_id IN [${copyIds.map((id) => JSON.stringify(id)).join(', ')}] AND doc_kind = "borrower"`;
}

/**
 * Drains the library outbox into Meilisearch: claim a batch of copies, read their documents,
 * delete their borrower documents (a returned or given copy has none any more), upsert the valid
 * documents, delete the missing copies, wait for the tasks (Meilisearch runs them in order), move
 * the copies whose document is invalid to the dead letters, then acknowledge the rest. A batch whose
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

      const { docs, gone, dead, synced } = sortDocuments(copyIds, await store.documents(copyIds));

      const tasks: number[] = [];
      const touched = [...synced, ...gone];
      if (touched.length > 0) {
        tasks.push(await meili.deleteDocumentsByFilter(LIBRARY_INDEX, borrowerDocsFilter(touched)));
      }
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
