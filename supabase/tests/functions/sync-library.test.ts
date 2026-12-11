import type { LibraryDoc } from '@exlibris/shared';
import { describe, expect, it } from 'vitest';
import { MeiliClient } from '../../functions/_shared/meili.ts';
import { drainLibraryOutbox, type OutboxStore } from '../../functions/sync-library/drain.ts';
import { jsonResponse, mockFetch } from './mock-fetch.ts';

const HOUSEHOLD = '11111111-1111-4111-8111-111111111111';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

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
function store(batches: string[][], existing: Set<string>, pendingAfter: number[] = [0]) {
  const acked: string[] = [];
  let claims = 0;
  let pendingCalls = 0;
  const outbox: OutboxStore = {
    claim: async () => {
      const copyIds = batches[claims] ?? [];
      claims += 1;
      return { claimId: `claim-${claims}`, copyIds };
    },
    documents: async (ids) => ids.filter((id) => existing.has(id)).map(docOf),
    ack: async (claimId) => {
      acked.push(claimId);
      return 1;
    },
    pending: async () => pendingAfter[Math.min(pendingCalls++, pendingAfter.length - 1)] ?? 0,
  };
  return { outbox, acked };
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
});
