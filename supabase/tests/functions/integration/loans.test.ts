// Phase 3 against the local stack: loan changes reach the library index, a borrower's tenant
// token finds the borrowed copy (and only it) until it is returned, a gift moves the document.
import {
  LendCopyResultSchema,
  LibraryDocSchema,
  MyContextSchema,
  SearchTokenResponseSchema,
  SyncLibraryResponseSchema,
} from '@exlibris/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callFunction, createUser, deleteUser, meili, rpc, stack, type TestUser } from './stack.ts';

interface Library {
  user: TestUser;
  householdId: string;
}

async function signUp(name: string): Promise<Library> {
  const user = await createUser(name);
  const context = MyContextSchema.parse(await rpc(user, 'get_my_context'));
  const household = context.households[0];
  if (!household) throw new Error('Sign-up did not create a household');
  return { user, householdId: household.id };
}

async function sync(library: Library) {
  const { status, body } = await callFunction('sync-library', library.user, {});
  expect(status).toBe(200);
  expect(SyncLibraryResponseSchema.parse(body).pending).toBe(0);
}

async function libraryDoc(id: string) {
  return LibraryDocSchema.parse(
    await meili(`/indexes/exlibris_library/documents/${id}`, stack.meiliBackendKey),
  );
}

async function documentStatus(id: string) {
  const response = await fetch(`${stack.meiliUrl}/indexes/exlibris_library/documents/${id}`, {
    headers: { Authorization: `Bearer ${stack.meiliBackendKey}` },
  });
  await response.body?.cancel();
  return response.status;
}

async function searchAs(library: Library, q: string, filter?: string) {
  const { body } = await callFunction('search-token', library.user);
  const token = SearchTokenResponseSchema.parse(body);
  const result = await meili<{ hits: { id: string }[] }>(
    `/indexes/${token.indexes.library}/search`,
    token.token,
    { method: 'POST', json: { q, ...(filter ? { filter } : {}) } },
  );
  return result.hits.map((hit) => hit.id);
}

let lea: Library;
let fred: Library;
let sam: Library;

beforeAll(async () => {
  [lea, fred, sam] = await Promise.all([signUp('Léa'), signUp('Fred'), signUp('Sam')]);
});

afterAll(async () => {
  await Promise.all([lea, fred, sam].filter(Boolean).map((library) => deleteUser(library.user)));
});

describe('loans in search', () => {
  it('lets the borrower find the borrowed copy until it is returned', async () => {
    const lent = await rpc<{ id: string }>(lea.user, 'add_copy', {
      p_title: 'Prêt Quasar Lointain',
      p_authors: ['Auteur Test'],
    });
    const kept = await rpc<{ id: string }>(lea.user, 'add_copy', {
      p_title: 'Gardé Quasar Lointain',
      p_authors: ['Auteur Test'],
    });
    const { loan, invite } = LendCopyResultSchema.parse(
      await rpc(lea.user, 'lend_copy', { p_copy_id: lent.id, p_type: 'loan' }),
    );
    expect(invite?.type).toBe('loan');
    await rpc(fred.user, 'accept_invite', { p_token_or_code: invite!.code });
    await sync(fred);

    // The lender's document: no borrower library, the borrower's name.
    const doc = await libraryDoc(lent.id);
    expect(doc).toMatchObject({
      copy_id: lent.id,
      doc_kind: 'owner',
      household_id: lea.householdId,
      status: 'lent_out',
      borrower_name: 'Fred',
      owner_library_name: 'Bibliothèque de Léa',
      lender_name: 'Léa',
      loan_id: loan.id,
      loan_status: 'active',
    });
    expect(doc.borrower_household_id).toBeUndefined();
    expect(doc.loan_started_at).toBeGreaterThan(0);

    // The borrower's document (id = loan id): book and loan fields only.
    const borrowed = await libraryDoc(loan.id);
    expect(borrowed).toMatchObject({
      copy_id: lent.id,
      doc_kind: 'borrower',
      borrower_household_id: fred.householdId,
      owner_library_name: 'Bibliothèque de Léa',
      lender_name: 'Léa',
      loan_status: 'active',
      title: 'Prêt Quasar Lointain',
    });
    for (const field of ['household_id', 'location', 'read_by', 'rating_avg', 'borrower_name']) {
      expect(borrowed).not.toHaveProperty(field);
    }

    expect(await searchAs(fred, 'Quasar Lointain')).toEqual([loan.id]);
    // "Prêtés par mes amis": the borrowed copies of a library.
    expect(await searchAs(fred, '', `borrower_household_id = "${fred.householdId}"`)).toEqual([
      loan.id,
    ]);
    expect(await searchAs(sam, 'Quasar Lointain')).toEqual([]);
    expect((await searchAs(lea, 'Quasar Lointain')).sort()).toEqual([lent.id, kept.id].sort());

    await rpc(fred.user, 'return_loan', { p_loan_id: loan.id });
    await sync(fred);
    expect(await libraryDoc(lent.id)).toMatchObject({
      status: 'home',
      borrower_name: null,
      loan_id: null,
    });
    // The returned loan's borrower document is gone from the index.
    expect(await documentStatus(loan.id)).toBe(404);
    expect(await searchAs(fred, 'Quasar Lointain')).toEqual([]);
  });

  it('moves a given copy to the recipient library', async () => {
    const copy = await rpc<{ id: string }>(lea.user, 'add_copy', {
      p_title: 'Cadeau Nébuleuse',
      p_ol_work_id: 'OL118986W',
    });
    await rpc(sam.user, 'accept_invite', {
      p_token_or_code: (await rpc<{ token: string }>(lea.user, 'create_friend_invite')).token,
    });
    const { loan } = LendCopyResultSchema.parse(
      await rpc(lea.user, 'lend_copy', {
        p_copy_id: copy.id,
        p_type: 'gift',
        p_to_user_id: sam.user.id,
      }),
    );
    expect(loan.status).toBe('pending');
    await rpc(sam.user, 'respond_to_loan', { p_loan_id: loan.id, p_accept: true });
    await sync(sam);
    expect(await libraryDoc(copy.id)).toMatchObject({
      household_id: sam.householdId,
      status: 'home',
      owner_library_name: 'Bibliothèque de Sam',
      loan_id: null,
    });
    expect(await searchAs(sam, 'Cadeau Nébuleuse')).toEqual([copy.id]);
    expect(await searchAs(lea, 'Cadeau Nébuleuse')).toEqual([]);
  });

  it('answers RPC errors with the mapped HTTP status', async () => {
    const response = await fetch(`${stack.apiUrl}/rest/v1/rpc/accept_invite`, {
      method: 'POST',
      headers: {
        apikey: stack.anonKey,
        Authorization: `Bearer ${sam.user.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_token_or_code: 'ZZZZZ-ZZZZZ' }),
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'PT404', message: 'invite_not_found' });

    const lent = await fetch(`${stack.apiUrl}/rest/v1/rpc/lend_copy`, {
      method: 'POST',
      headers: {
        apikey: stack.anonKey,
        Authorization: `Bearer ${sam.user.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_copy_id: '00000000-0000-4000-8000-000000000000' }),
    });
    expect(lent.status).toBe(404);
    expect(await lent.json()).toMatchObject({ code: 'PT404', message: 'copy_not_found' });
  });
});
