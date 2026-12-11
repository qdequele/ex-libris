// Phase 4 against the local stack, through PostgREST as the app calls it: every result parses
// with its shared schema. The three flows: add a friend by name; see a friend's library and
// profile; who has this book → ask to borrow it → accepted.
import { randomUUID } from 'node:crypto';
import {
  FriendLibrariesSchema,
  FriendLibraryCopiesSchema,
  FriendProfileSchema,
  FriendRequestResultSchema,
  FriendsWithWorkSchema,
  LoanSchema,
  MyContextSchema,
  MyFriendRequestsSchema,
  MyLoansSchema,
  NotificationSchema,
  NotificationPayloadSchemas,
  notificationText,
  ReviewSchema,
  RPC_ERROR_STATUS,
  SearchPeopleSchema,
  WorkReviewsSchema,
} from '@exlibris/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUser, deleteUser, rest, rpc, stack, type TestUser } from './stack.ts';

interface Person {
  user: TestUser;
  name: string;
  householdId: string;
  memberId: string;
}

const tag = randomUUID().slice(0, 8).replace(/[0-9]/g, 'x');

async function signUp(first: string): Promise<Person> {
  const name = `${first} Zq${tag}`;
  const user = await createUser(name);
  const context = MyContextSchema.parse(await rpc(user, 'get_my_context'));
  const household = context.households[0];
  if (!household) throw new Error('Sign-up did not create a household');
  return { user, name, householdId: household.id, memberId: household.my_member_id };
}

async function rpcStatus(user: TestUser, name: string, args: Record<string, unknown>) {
  const response = await fetch(`${stack.apiUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      apikey: stack.anonKey,
      Authorization: `Bearer ${user.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  const body = (await response.json()) as { message?: string };
  return { status: response.status, message: body.message };
}

async function lastNotification(person: Person, type: string) {
  const rows = await rest<unknown[]>(
    person.user,
    'GET',
    `notifications?type=eq.${type}&order=created_at.desc&limit=1`,
  );
  return NotificationSchema.parse(rows[0]);
}

let lea: Person;
let fred: Person;
let nora: Person;

beforeAll(async () => {
  [lea, fred, nora] = await Promise.all([signUp('Léa'), signUp('Fred'), signUp('Nora')]);
});

afterAll(async () => {
  await Promise.all([lea, fred, nora].filter(Boolean).map((person) => deleteUser(person.user)));
});

describe('social', () => {
  it('adds a friend by name', async () => {
    const found = SearchPeopleSchema.parse(
      await rpc(fred.user, 'search_people', { p_query: `lea zq${tag}` }),
    );
    expect(found).toEqual([
      { user_id: lea.user.id, display_name: lea.name, avatar_url: null, relation: 'none' },
    ]);

    // A GET runs read-only: refused, so the throttle cannot be bypassed.
    const get = await fetch(
      `${stack.apiUrl}/rest/v1/rpc/search_people?p_query=${encodeURIComponent('zq' + tag)}`,
      { headers: { apikey: stack.anonKey, Authorization: `Bearer ${fred.user.accessToken}` } },
    );
    expect(get.status).toBe(RPC_ERROR_STATUS.read_only_transaction);
    await get.body?.cancel();

    expect(
      FriendRequestResultSchema.parse(
        await rpc(fred.user, 'send_friend_request', { p_user_id: lea.user.id }),
      ).relation,
    ).toBe('request_sent');
    const requests = MyFriendRequestsSchema.parse(await rpc(lea.user, 'my_friend_requests'));
    expect(requests.incoming.map((r) => r.user_id)).toEqual([fred.user.id]);

    const notification = await lastNotification(lea, 'friend_request');
    const payload = NotificationPayloadSchemas.friend_request.parse(notification.payload);
    expect(notificationText('friend_request', payload).body).toBe(
      `${fred.name} veut devenir ton ami.`,
    );

    expect(
      FriendRequestResultSchema.parse(
        await rpc(lea.user, 'respond_to_friend_request', {
          p_user_id: fred.user.id,
          p_accept: true,
        }),
      ).relation,
    ).toBe('friend');
    NotificationPayloadSchemas.friend_accepted.parse(
      (await lastNotification(fred, 'friend_accepted')).payload,
    );

    // Opting out hides Léa from Nora, not from her friend Fred.
    await rpc(lea.user, 'update_my_profile', { p_discoverable: false });
    expect(await rpc(nora.user, 'search_people', { p_query: `lea zq${tag}` })).toEqual([]);
    expect(
      SearchPeopleSchema.parse(
        await rpc(fred.user, 'search_people', { p_query: `lea zq${tag}` }),
      )[0]?.relation,
    ).toBe('friend');
    expect(await rpcStatus(nora.user, 'send_friend_request', { p_user_id: lea.user.id })).toEqual({
      status: RPC_ERROR_STATUS.user_not_found,
      message: 'user_not_found',
    });
  });

  it("shows a friend's library and activity, never the lender's own data", async () => {
    const germinal = await rpc<{ id: string }>(lea.user, 'add_copy', {
      p_title: 'Germinal',
      p_authors: ['Émile Zola'],
      p_ol_work_id: 'OL920001W',
      p_location: 'Bureau secret',
    });
    await rpc(lea.user, 'set_read_status', {
      p_member_id: lea.memberId,
      p_work_key: 'ol:OL920001W',
      p_status: 'read',
    });
    ReviewSchema.parse(
      await rpc(lea.user, 'upsert_review', {
        p_member_id: lea.memberId,
        p_work_key: 'ol:OL920001W',
        p_rating: 5,
        p_comment: 'Magistral',
      }),
    );

    const libraries = FriendLibrariesSchema.parse(
      await rpc(fred.user, 'friend_libraries', { p_user_id: lea.user.id }),
    );
    expect(libraries).toHaveLength(1);
    const copies = FriendLibraryCopiesSchema.parse(
      await rpc(fred.user, 'friend_library_copies', { p_household_id: lea.householdId }),
    );
    expect(copies.items).toEqual([
      expect.objectContaining({ copy_id: germinal.id, availability: 'available' }),
    ]);
    expect(JSON.stringify(copies)).not.toContain('Bureau secret');

    const profile = FriendProfileSchema.parse(
      await rpc(fred.user, 'friend_profile', { p_user_id: lea.user.id }),
    );
    expect(profile.recent_reads.map((read) => read.book?.title)).toEqual(['Germinal']);
    const reviews = WorkReviewsSchema.parse(
      await rpc(fred.user, 'work_reviews', { p_work_key: 'ol:OL920001W' }),
    );
    expect(reviews.reviews.map((r) => [r.author_name, r.source, r.rating])).toEqual([
      [lea.name, 'friend', 5],
    ]);

    expect(
      await rpcStatus(nora.user, 'friend_library_copies', { p_household_id: lea.householdId }),
    ).toEqual({ status: RPC_ERROR_STATUS.household_not_found, message: 'household_not_found' });
  });

  it('finds who has a book, asks to borrow it, and the library lends it', async () => {
    const who = FriendsWithWorkSchema.parse(
      await rpc(fred.user, 'friends_with_work', { p_work_key: 'ol:OL920001W' }),
    );
    expect(who).toHaveLength(1);
    const copy = who[0]!;
    expect(copy).toMatchObject({ availability: 'available', can_request: true, my_request: null });

    const requested = LoanSchema.parse(
      await rpc(fred.user, 'request_loan', { p_copy_id: copy.copy_id, p_note: 'Merci !' }),
    );
    expect(requested).toMatchObject({ status: 'requested', direction: 'borrowed' });

    const lent = MyLoansSchema.parse(await rpc(lea.user, 'my_loans')).lent;
    expect(lent.map((loan) => [loan.id, loan.status])).toEqual([[requested.id, 'requested']]);
    const asked = NotificationPayloadSchemas.loan_requested.parse(
      (await lastNotification(lea, 'loan_requested')).payload,
    );
    expect(notificationText('loan_requested', asked).body).toBe(
      `${fred.name} aimerait t'emprunter « Germinal ».`,
    );

    const accepted = LoanSchema.parse(
      await rpc(lea.user, 'respond_to_loan_request', { p_loan_id: requested.id, p_accept: true }),
    );
    expect(accepted).toMatchObject({ status: 'active', lender_name: lea.name, direction: 'lent' });
    NotificationPayloadSchemas.loan_accepted.parse(
      (await lastNotification(fred, 'loan_accepted')).payload,
    );
    expect(
      FriendsWithWorkSchema.parse(
        await rpc(fred.user, 'friends_with_work', { p_work_key: 'ol:OL920001W' }),
      )[0],
    ).toMatchObject({
      availability: 'lent',
      can_request: false,
      my_request: { loan_id: requested.id, status: 'active' },
    });
  });
});
