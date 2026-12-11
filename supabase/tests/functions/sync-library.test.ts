import type { LibraryDoc } from '@exlibris/shared';
import { describe, expect, it } from 'vitest';
import { serveFunction } from '../../functions/_shared/http.ts';
import { MeiliClient } from '../../functions/_shared/meili.ts';
import {
  drainLibraryOutbox,
  type DeadLetter,
  type DocumentRow,
  type OutboxStore,
} from '../../functions/sync-library/drain.ts';
import { createSyncLibraryHandler } from '../../functions/sync-library/handler.ts';
import { jsonResponse, mockFetch } from './mock-fetch.ts';

const HOUSEHOLD = '11111111-1111-4111-8111-111111111111';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
/** Not an RFC 9562 UUID (version nibble 1, variant nibble 1), but a valid Postgres uuid. */
const LEGACY = '11111111-1111-1111-1111-111111111111';

const docOf = (id: string): LibraryDoc => ({
  id,
  household_id: HOUSEHOLD,
  work_key: 'ol:OL1W',
  ol_work_id: 'OL1W',
  isbn: null,
  title: 'Titre',
  authors: [],
  cover_url: null,
  status: 'home',
  location: null,
  added_via: 'manual',
  created_at: 1_765_000_000,
  read_by: [],
  reading_by: [],
  to_read_by: [],
  rating_avg: null,
  borrower_name: null,
});

/** In-memory outbox: `batches` are handed out by claim(), in order. */
function store(
  batches: string[][],
  existing: Set<string>,
  pendingAfter: number[] = [0],
  overrides: Map<string, Omit<DocumentRow, 'copyId'>> = new Map(),
) {
  const acked: string[] = [];
  const dead: { claimId: string; entries: DeadLetter[] }[] = [];
  let claims = 0;
  let pendingCalls = 0;
  const outbox: OutboxStore = {
    claim: async () => {
      const copyIds = batches[claims] ?? [];
      claims += 1;
      return { claimId: `claim-${claims}`, copyIds };
    },
    documents: async (ids) =>
      ids
        .filter((id) => existing.has(id))
        .map((id) => ({ copyId: id, document: docOf(id), error: null, ...overrides.get(id) })),
    deadLetter: async (claimId, entries) => {
      dead.push({ claimId, entries });
      return entries.length;
    },
    ack: async (claimId) => {
      acked.push(claimId);
      return 1;
    },
    pending: async () => pendingAfter[Math.min(pendingCalls++, pendingAfter.length - 1)] ?? 0,
  };
  return { outbox, acked, dead };
}

function meili(taskStatus: 'succeeded' | 'failed' = 'succeeded') {
  let uid = 0;
  const mock = mockFetch([
    {
      method: 'POST',
      url: /\/documents\?primaryKey=id$/,
      respond: () => jsonResponse({ taskUid: ++uid }, 202),
    },
    {
      method: 'POST',
      url: /\/documents\/delete-batch$/,
      respond: () => jsonResponse({ taskUid: ++uid }, 202),
    },
    {
      url: /\/tasks\/\d+$/,
      respond: ({ url }) =>
        jsonResponse({
          uid: Number(url.split('/').pop()),
          status: taskStatus,
          error: taskStatus === 'failed' ? { code: 'invalid_document_id' } : null,
        }),
    },
  ]);
  return {
    client: new MeiliClient({ url: 'http://meili.test', apiKey: 'backend', fetch: mock.fetch }),
    mock,
  };
}

const noSleep = async () => {};

describe('sync-library drain', () => {
  it('upserts existing copies, deletes the missing ones, then acknowledges', async () => {
    const { outbox, acked } = store([[A, B]], new Set([A]));
    const { client, mock } = meili();
    const result = await drainLibraryOutbox(outbox, client, {
      householdIds: null,
      wait: false,
      budgetMs: 5000,
      sleep: noSleep,
    });
    expect(result).toEqual({ upserted: 1, deleted: 1, pending: 0, timedOut: false });
    expect(acked).toEqual(['claim-1']);
    const add = mock.calls.find((call) => call.url.includes('/exlibris_library/documents?'));
    expect(add?.body).toEqual([docOf(A)]);
    const del = mock.calls.find((call) => call.url.endsWith('/delete-batch'));
    expect(del?.body).toEqual([B]);
  });

  it('dead-letters invalid documents and still pushes the healthy ones', async () => {
    // Oldest first: the poison copies come before the healthy ones in the same batch.
    const overrides = new Map<string, Omit<DocumentRow, 'copyId'>>([
      [A, { document: { ...docOf(A), authors: [null] }, error: null }],
      [B, { document: null, error: 'build_failed:22003' }],
    ]);
    const { outbox, acked, dead } = store(
      [[A, B, C, LEGACY], []],
      new Set([A, B, C, LEGACY]),
      [0],
      overrides,
    );
    const { client, mock } = meili();
    const warnings: string[] = [];
    const result = await drainLibraryOutbox(outbox, client, {
      householdIds: null,
      wait: false,
      budgetMs: 5000,
      sleep: noSleep,
      warn: (message) => warnings.push(message),
    });
    expect(result).toEqual({ upserted: 2, deleted: 0, pending: 0, timedOut: false });
    const add = mock.calls.find((call) => call.url.includes('/exlibris_library/documents?'));
    expect(add?.body).toEqual([docOf(C), docOf(LEGACY)]);
    expect(mock.calls.some((call) => call.url.endsWith('/delete-batch'))).toBe(false);
    expect(dead).toEqual([
      {
        claimId: 'claim-1',
        entries: [
          { copyId: A, reason: 'invalid_document:authors.0 invalid_type' },
          { copyId: B, reason: 'build_failed:22003' },
        ],
      },
    ]);
    expect(acked).toEqual(['claim-1']);
    // Logged by copy id and error code, never with the document content.
    expect(warnings).toHaveLength(2);
    expect(warnings.join('\n')).not.toContain('Titre');
  });

  it('is clean on the next drain once the poison copy is dead-lettered', async () => {
    // The dead-lettered copy left the outbox: the next claim only holds new healthy copies.
    const { outbox, acked, dead } = store([[C]], new Set([C]));
    const { client } = meili();
    const result = await drainLibraryOutbox(outbox, client, {
      householdIds: null,
      wait: false,
      budgetMs: 5000,
      sleep: noSleep,
    });
    expect(result).toEqual({ upserted: 1, deleted: 0, pending: 0, timedOut: false });
    expect(dead).toEqual([]);
    expect(acked).toEqual(['claim-1']);
  });

  it('does not dead-letter or acknowledge when Meilisearch fails', async () => {
    const overrides = new Map<string, Omit<DocumentRow, 'copyId'>>([
      [A, { document: null, error: 'build_failed:22003' }],
    ]);
    const { outbox, acked, dead } = store([[A, C]], new Set([A, C]), [0], overrides);
    const { client } = meili('failed');
    await expect(
      drainLibraryOutbox(outbox, client, {
        householdIds: null,
        wait: false,
        budgetMs: 5000,
        sleep: noSleep,
      }),
    ).rejects.toMatchObject({ code: 'upstream_error' });
    expect(dead).toEqual([]);
    expect(acked).toEqual([]);
  });

  it('does not acknowledge a batch whose Meilisearch task failed', async () => {
    const { outbox, acked } = store([[A]], new Set([A]));
    const { client } = meili('failed');
    await expect(
      drainLibraryOutbox(outbox, client, {
        householdIds: null,
        wait: false,
        budgetMs: 5000,
        sleep: noSleep,
      }),
    ).rejects.toMatchObject({ code: 'upstream_error' });
    expect(acked).toEqual([]);
  });

  it('waits for rows held by another drain when asked to', async () => {
    // First pending() sees one row claimed elsewhere; the next one sees it acknowledged.
    const { outbox } = store([], new Set(), [1, 0]);
    const { client } = meili();
    const result = await drainLibraryOutbox(outbox, client, {
      householdIds: [HOUSEHOLD],
      wait: true,
      budgetMs: 5000,
      sleep: noSleep,
    });
    expect(result).toEqual({ upserted: 0, deleted: 0, pending: 0, timedOut: false });
  });

  it('reports a timeout when rows stay pending', async () => {
    const { outbox } = store([], new Set(), [3]);
    const { client } = meili();
    let now = 0;
    const result = await drainLibraryOutbox(outbox, client, {
      householdIds: [HOUSEHOLD],
      wait: true,
      budgetMs: 1000,
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
    });
    expect(result).toEqual({ upserted: 0, deleted: 0, pending: 3, timedOut: true });
  });

  it('claims non-RFC ids and dead-letters through the Postgres RPCs', async () => {
    let claims = 0;
    const supabase = mockFetch([
      {
        method: 'POST',
        url: /\/rpc\/sync_library_claim$/,
        respond: () =>
          jsonResponse([{ claim_id: LEGACY, copy_ids: claims++ === 0 ? [LEGACY, A] : [] }]),
      },
      {
        method: 'POST',
        url: /\/rpc\/sync_library_documents$/,
        respond: () =>
          jsonResponse([
            { copy_id: A, document: null, error: 'build_failed:22003' },
            { copy_id: LEGACY, document: docOf(LEGACY), error: null },
          ]),
      },
      { method: 'POST', url: /\/rpc\/sync_library_dead_letter$/, respond: () => jsonResponse(1) },
      { method: 'POST', url: /\/rpc\/sync_library_ack$/, respond: () => jsonResponse(1) },
      { method: 'POST', url: /\/rpc\/sync_library_pending$/, respond: () => jsonResponse(0) },
    ]);
    const { client, mock } = meili();
    const serve = serveFunction(
      'sync-library',
      createSyncLibraryHandler({
        supabase: {
          url: 'http://kong:8000',
          anonKey: 'anon',
          serviceRoleKey: 'service',
          fetch: supabase.fetch,
        },
        meili: client,
        syncSecret: 'secret',
      }),
    );
    const response = await serve(
      new Request('http://localhost/sync-library', {
        method: 'POST',
        headers: { 'x-sync-secret': 'secret' },
        body: JSON.stringify({ source: 'trigger' }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ upserted: 1, deleted: 0, pending: 0, timedOut: false });
    const add = mock.calls.find((call) => call.url.includes('/exlibris_library/documents?'));
    expect(add?.body).toEqual([docOf(LEGACY)]);
    const deadLetter = supabase.calls.find((call) =>
      call.url.endsWith('/sync_library_dead_letter'),
    );
    expect(deadLetter?.body).toEqual({
      p_claim_id: LEGACY,
      p_entries: [{ copy_id: A, reason: 'build_failed:22003' }],
    });
    const calls = supabase.calls.map((call) => call.url.split('/').pop());
    expect(calls.indexOf('sync_library_dead_letter')).toBeLessThan(
      calls.indexOf('sync_library_ack'),
    );
  });
});
