import {
  IsbnLookupResponseSchema,
  LibraryDocSchema,
  MyContextSchema,
  SearchTokenResponseSchema,
  SyncLibraryResponseSchema,
  type BookDoc,
} from '@exlibris/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeJwt } from '../mock-fetch.ts';
import {
  callFunction,
  createUser,
  deleteUser,
  meili,
  rest,
  rpc,
  stack,
  waitForMeiliTask,
  type TestUser,
} from './stack.ts';

interface Library {
  user: TestUser;
  householdId: string;
  memberId: string;
}

async function signUp(name: string): Promise<Library> {
  const user = await createUser(name);
  const context = MyContextSchema.parse(await rpc(user, 'get_my_context'));
  const household = context.households[0];
  if (!household) throw new Error('Sign-up did not create a household');
  return { user, householdId: household.id, memberId: household.my_member_id };
}

async function addCopy(library: Library, title: string): Promise<string> {
  const copy = await rpc<{ id: string }>(library.user, 'add_copy', {
    p_title: title,
    p_authors: ['Auteur Test'],
    p_household_id: library.householdId,
    p_location: 'Salon',
  });
  return copy.id;
}

async function sync(library: Library) {
  const { status, body } = await callFunction('sync-library', library.user, {});
  expect(status).toBe(200);
  const result = SyncLibraryResponseSchema.parse(body);
  expect(result.timedOut).toBe(false);
  expect(result.pending).toBe(0);
  return result;
}

async function libraryDoc(id: string) {
  try {
    return LibraryDocSchema.parse(
      await meili(`/indexes/exlibris_library/documents/${id}`, stack.meiliBackendKey),
    );
  } catch (error) {
    if (error instanceof Error && error.message.includes('-> 404')) return null;
    throw error;
  }
}

let alice: Library;
let bob: Library;

beforeAll(async () => {
  [alice, bob] = await Promise.all([signUp('Alice'), signUp('Bob')]);
});

afterAll(async () => {
  await Promise.all([alice, bob].filter(Boolean).map((library) => deleteUser(library.user)));
});

describe('sync-library', () => {
  it('indexes a new copy, its read statuses, and removes it once deleted', async () => {
    const copyId = await addCopy(alice, 'Le Livre de Sync');
    await sync(alice);
    const added = await libraryDoc(copyId);
    expect(added).toMatchObject({
      id: copyId,
      household_id: alice.householdId,
      title: 'Le Livre de Sync',
      location: 'Salon',
      read_by: [],
    });

    await rpc(alice.user, 'set_read_status', {
      p_member_id: alice.memberId,
      p_work_key: added?.work_key,
      p_status: 'read',
    });
    await sync(alice);
    expect((await libraryDoc(copyId))?.read_by).toEqual([alice.memberId]);

    await rest(alice.user, 'DELETE', `copies?id=eq.${copyId}`);
    await sync(alice);
    expect(await libraryDoc(copyId)).toBeNull();
  });

  it('is woken by the database trigger without any call from the app', async () => {
    const copyId = await addCopy(alice, 'Le Livre du Trigger');
    let doc = null;
    for (let i = 0; i < 50 && !doc; i++) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      doc = await libraryDoc(copyId);
    }
    expect(doc?.title).toBe('Le Livre du Trigger');
    await rest(alice.user, 'DELETE', `copies?id=eq.${copyId}`);
  });

  it('removes the library of a deleted account from the index', async () => {
    const carol = await signUp('Carol');
    const copyId = await addCopy(carol, 'Le Livre Orphelin');
    await sync(carol);
    expect(await libraryDoc(copyId)).not.toBeNull();

    // The household goes with its last account; the database trigger drains the deletion.
    await deleteUser(carol.user);
    let doc = await libraryDoc(copyId);
    for (let i = 0; i < 50 && doc; i++) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      doc = await libraryDoc(copyId);
    }
    expect(doc).toBeNull();
  });

  it('refuses a copy with a client-chosen id or a null author', async () => {
    await expect(
      rest(alice.user, 'POST', 'copies', {
        id: '11111111-1111-1111-1111-111111111111',
        household_id: alice.householdId,
        ol_work_id: 'OL1W',
        title_snapshot: 'Intrus',
      }),
    ).rejects.toThrow(/-> 403/);
    await expect(
      rest(alice.user, 'POST', 'copies', {
        household_id: alice.householdId,
        ol_work_id: 'OL1W',
        title_snapshot: 'Intrus',
        authors_snapshot: [null],
      }),
    ).rejects.toThrow(/-> 400/);
  });

  it('rejects anonymous calls and a wrong sync secret', async () => {
    expect((await callFunction('sync-library', null)).status).toBe(401);
    const wrongSecret = await fetch(`${stack.apiUrl}/functions/v1/sync-library`, {
      method: 'POST',
      headers: { 'x-sync-secret': 'wrong' },
    });
    expect(wrongSecret.status).toBe(401);
  });
});

describe('search-token', () => {
  it('only lets each household search its own library', async () => {
    const [aliceCopy, bobCopy] = await Promise.all([
      addCopy(alice, 'Isolation Alpha Zephyr'),
      addCopy(bob, 'Isolation Beta Zephyr'),
    ]);
    await Promise.all([sync(alice), sync(bob)]);

    const { status, body } = await callFunction('search-token', alice.user);
    expect(status).toBe(200);
    const token = SearchTokenResponseSchema.parse(body);
    expect(token.householdIds).toEqual([alice.householdId]);
    const { payload } = decodeJwt(token.token);
    expect(JSON.stringify(payload)).toContain(alice.householdId);
    expect(JSON.stringify(payload)).not.toContain(bob.householdId);
    // Ten minutes.
    expect(Number(payload.exp) - Date.now() / 1000).toBeGreaterThan(590);
    expect(Number(payload.exp) - Date.now() / 1000).toBeLessThanOrEqual(600);

    const search = await meili<{ hits: { id: string; household_id: string }[] }>(
      `/indexes/${token.indexes.library}/search`,
      token.token,
      { method: 'POST', json: { q: 'Isolation Zephyr' } },
    );
    expect(search.hits.map((hit) => hit.id)).toEqual([aliceCopy]);
    expect(search.hits.map((hit) => hit.id)).not.toContain(bobCopy);

    // Even an explicit filter on the other household cannot widen the tenant rules.
    const widened = await meili<{ hits: unknown[] }>(
      `/indexes/${token.indexes.library}/search`,
      token.token,
      { method: 'POST', json: { q: '', filter: `household_id = "${bob.householdId}"` } },
    );
    expect(widened.hits).toEqual([]);

    // The catalogue stays searchable with the same token.
    const books = await fetch(`${stack.meiliUrl}/indexes/${token.indexes.books}/search`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: '', limit: 1 }),
    });
    expect(books.status).toBe(200);

    // The token cannot write.
    const write = await fetch(`${stack.meiliUrl}/indexes/${token.indexes.library}/documents`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token.token}`, 'Content-Type': 'application/json' },
      body: '[]',
    });
    expect(write.status).toBeGreaterThanOrEqual(400);
  });

  it('requires a signed-in user', async () => {
    expect((await callFunction('search-token', null)).status).toBe(401);
  });
});

describe('isbn-lookup', () => {
  // A synthetic catalogue entry (valid ISBN-13 in an unassigned 979-0 range), removed afterwards.
  const testDoc: BookDoc = {
    key: 'OL999999990M',
    id: 'OL999999990W',
    edition_id: 'OL999999990M',
    title: 'Livre de test isbn-lookup',
    subtitle: null,
    authors: ['Auteur Test'],
    first_publish_year: 2001,
    publish_year: 2001,
    languages: ['fre'],
    isbns: ['9790999999997'],
    publisher: null,
    editions_count: 1,
    cover_id: null,
    edition_score: 1_002_001,
    popularity: 0,
    thema: [],
    dewey: null,
    lcc: null,
  };

  beforeAll(async () => {
    const task = await meili<{ taskUid: number }>(
      '/indexes/exlibris_editions/documents?primaryKey=key',
      stack.meiliBackendKey,
      { method: 'POST', json: [testDoc] },
    );
    await waitForMeiliTask(task.taskUid);
  });

  afterAll(async () => {
    const task = await meili<{ taskUid: number }>(
      `/indexes/exlibris_editions/documents/${testDoc.key}`,
      stack.meiliBackendKey,
      { method: 'DELETE' },
    );
    await waitForMeiliTask(task.taskUid);
  });

  it('answers an indexed ISBN from the catalogue', async () => {
    const { status, body } = await callFunction('isbn-lookup', alice.user, {
      isbn: '979-0-9999999-9-7',
    });
    expect(status).toBe(200);
    const result = IsbnLookupResponseSchema.parse(body);
    expect(result.source).toBe('index');
    expect(result.isbn).toBe('9790999999997');
    expect(result.book?.id).toBe(testDoc.id);
  });

  it('rejects an invalid ISBN and anonymous calls', async () => {
    const invalid = await callFunction('isbn-lookup', alice.user, { isbn: '1234' });
    expect(invalid.status).toBe(400);
    expect(invalid.body).toMatchObject({ error: { code: 'invalid_isbn' } });
    expect((await callFunction('isbn-lookup', null, { isbn: '9790999999997' })).status).toBe(401);
  });
});
