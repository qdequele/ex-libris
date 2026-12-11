import { describe, expect, it } from 'vitest';
import { FriendLibraryCopiesSchema, FriendWithWorkSchema, PersonSchema } from './household.ts';
import { LOAN_STATUSES } from './loans.ts';
import {
  NOTIFICATION_TYPES,
  NotificationPayloadSchemas,
  notificationText,
} from './notifications.ts';
import { RPC_ERROR_STATUS } from './rpc-errors.ts';

const ID = '0b9e6a4c-2f0e-4a8d-8c55-3d1f2b7e9a01';

describe('social notifications', () => {
  it('has a payload schema and a sober French text, with tu, for every type', () => {
    for (const type of NOTIFICATION_TYPES) {
      expect(NotificationPayloadSchemas[type]).toBeDefined();
      const { title, body } = notificationText(type, {});
      expect(title).not.toMatch(/!/);
      expect(body).not.toMatch(/!|vous|votre/i);
    }
  });

  it('words the Phase 4 notifications', () => {
    expect(notificationText('friend_request', { from_user_id: ID, from_name: 'Léa' })).toEqual({
      title: "Demande d'ami",
      body: 'Léa veut devenir ton ami.',
    });
    expect(notificationText('friend_accepted', { by_user_id: ID, by_name: 'Léa' }).body).toBe(
      "Léa a accepté ta demande d'ami.",
    );
    expect(
      notificationText('loan_requested', { loan_id: ID, by_name: 'Fred', book_title: 'Nana' }).body,
    ).toBe("Fred aimerait t'emprunter « Nana ».");
  });
});

describe('social schemas', () => {
  it('describe what a friend receives, and nothing more', () => {
    const copy = {
      copy_id: ID,
      work_key: 'ol:OL1W',
      ol_work_id: 'OL1W',
      title: 'Nana',
      authors: ['Émile Zola'],
      cover_url: null,
      availability: 'lent',
    };
    expect(FriendLibraryCopiesSchema.parse({ total: 1, items: [copy] }).items[0]).toEqual(copy);
    expect(
      FriendLibraryCopiesSchema.parse({ total: 1, items: [{ ...copy, location: 'Salon' }] })
        .items[0],
    ).not.toHaveProperty('location');
    expect(
      PersonSchema.safeParse({ user_id: ID, display_name: 'A', avatar_url: null, relation: 'x' })
        .success,
    ).toBe(false);
    expect(
      FriendWithWorkSchema.shape.my_request.parse({ loan_id: ID, status: 'requested' }),
    ).toEqual({ loan_id: ID, status: 'requested' });
  });

  it('knows the new loan status and errors', () => {
    expect(LOAN_STATUSES).toContain('requested');
    expect(RPC_ERROR_STATUS.user_not_found).toBe(404);
    expect(RPC_ERROR_STATUS.own_copy).toBe(400);
  });

  it('knows the expired request status and the request cooldown', () => {
    expect(LOAN_STATUSES).toContain('expired');
    expect(RPC_ERROR_STATUS.request_cooldown).toBe(429);
  });
});
