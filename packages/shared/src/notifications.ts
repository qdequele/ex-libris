import { z } from 'zod';

const Timestamp = z.string().min(1);
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * In-app notifications (`public.notifications`, one row per recipient), written by database
 * triggers and the daily reminder job; the `notify` Edge Function pushes them through Expo.
 * The app reads its rows directly (RLS: recipient only), marks them read with
 * `update notifications set read_at = now()` or `mark_notifications_read(p_ids?)`, and may
 * subscribe to Realtime inserts on `notifications` (filter `user_id=eq.<me>`).
 */
export const NOTIFICATION_TYPES = [
  /** A friend invite of mine was accepted. */
  'invite_accepted',
  /** Someone joined one of my libraries. */
  'household_joined',
  /** A friend offers me a loan or a gift (pending: accept or decline). */
  'loan_received',
  /** My loan / gift offer was accepted (directly or through its invite). */
  'loan_accepted',
  'loan_declined',
  /** The other side marked the loan returned (the lender side: a member of the library). */
  'loan_returned',
  /**
   * A borrowed book is due tomorrow (borrower) or overdue (borrower and lender side; the lender
   * side alone for a loan to a name). Overdue: once, then weekly.
   */
  'return_reminder',
  /** Someone asks to be my friend (`respond_to_friend_request`). */
  'friend_request',
  /** My friend request was accepted. */
  'friend_accepted',
  /** A friend asks to borrow a book of one of my libraries (every account member is told). */
  'loan_requested',
] as const;
export const NotificationTypeSchema = z.enum(NOTIFICATION_TYPES);
export type NotificationType = z.infer<typeof NotificationTypeSchema>;

export const PUSH_STATUSES = ['pending', 'sent', 'skipped', 'failed'] as const;

/** Payloads (jsonb), by type. Every name is the one at the time of the event. */
export const NotificationPayloadSchemas = {
  invite_accepted: z.object({
    invite_id: z.guid(),
    invite_type: z.string(),
    by_user_id: z.guid(),
    by_name: z.string().nullable(),
  }),
  household_joined: z.object({
    household_id: z.guid(),
    household_name: z.string().nullable(),
    member_id: z.guid(),
    member_name: z.string().nullable(),
  }),
  loan_received: z.object({
    loan_id: z.guid(),
    loan_type: z.enum(['loan', 'gift']),
    from_name: z.string().nullable(),
    book_title: z.string().nullable(),
    due_date: DateOnly.nullable(),
  }),
  loan_accepted: z.object({
    loan_id: z.guid(),
    loan_type: z.enum(['loan', 'gift']),
    by_name: z.string().nullable(),
    book_title: z.string().nullable(),
  }),
  loan_declined: z.object({
    loan_id: z.guid(),
    loan_type: z.enum(['loan', 'gift']),
    by_name: z.string().nullable(),
    book_title: z.string().nullable(),
  }),
  loan_returned: z.object({
    loan_id: z.guid(),
    by_name: z.string().nullable(),
    book_title: z.string().nullable(),
  }),
  return_reminder: z.object({
    loan_id: z.guid(),
    kind: z.enum(['due_tomorrow', 'overdue']),
    due_date: DateOnly,
    book_title: z.string().nullable(),
    /** The reminder goes to the borrower: the lender's name. */
    lender_name: z.string().nullable(),
    /** The borrower's name (an app user's or the name typed for a loan to a name). */
    borrower_name: z.string().nullable(),
    /** Set when the reminder goes to the lender side (overdue loans only). */
    to_lender: z.boolean(),
  }),
  friend_request: z.object({
    from_user_id: z.guid(),
    from_name: z.string().nullable(),
  }),
  friend_accepted: z.object({
    by_user_id: z.guid(),
    by_name: z.string().nullable(),
  }),
  loan_requested: z.object({
    loan_id: z.guid(),
    by_name: z.string().nullable(),
    book_title: z.string().nullable(),
    household_name: z.string().nullable(),
  }),
} as const satisfies Record<NotificationType, z.ZodType>;

/** A row of `public.notifications` as the app reads it. */
export const NotificationSchema = z.object({
  id: z.guid(),
  user_id: z.guid(),
  type: NotificationTypeSchema,
  payload: z.record(z.string(), z.unknown()),
  created_at: Timestamp,
  read_at: Timestamp.nullable(),
  push_status: z.enum(PUSH_STATUSES),
});
export type Notification = z.infer<typeof NotificationSchema>;

export const PUSH_PLATFORMS = ['ios', 'android'] as const;
export const PushPlatformSchema = z.enum(PUSH_PLATFORMS);
export type PushPlatform = z.infer<typeof PushPlatformSchema>;

/** `ExponentPushToken[…]` (from `getExpoPushTokenAsync`), as `register_push_token` accepts. */
export const EXPO_PUSH_TOKEN_REGEX = /^Expo(nent)?PushToken\[[^\]]+\]$/;

const quote = (value: unknown) =>
  typeof value === 'string' && value ? `« ${value} »` : 'un livre';
const who = (value: unknown, fallback = "Quelqu'un") =>
  typeof value === 'string' && value ? value : fallback;

/**
 * French title and body of a notification (push and in-app list), addressing the reader with
 * "tu". Unknown payload fields fall back to neutral wording, never to an error.
 */
export function notificationText(
  type: NotificationType,
  payload: Record<string, unknown>,
): { title: string; body: string } {
  switch (type) {
    case 'invite_accepted':
      return {
        title: 'Invitation acceptée',
        body: `${who(payload.by_name)} a accepté ton invitation.`,
      };
    case 'household_joined':
      return {
        title: 'Nouveau membre',
        body: `${who(payload.member_name)} a rejoint ${
          typeof payload.household_name === 'string' && payload.household_name
            ? payload.household_name
            : 'ta bibliothèque'
        }.`,
      };
    case 'loan_received':
      return payload.loan_type === 'gift'
        ? {
            title: 'Un livre pour toi',
            body: `${who(payload.from_name)} t'offre ${quote(payload.book_title)}.`,
          }
        : {
            title: 'Proposition de prêt',
            body: `${who(payload.from_name)} te prête ${quote(payload.book_title)}.`,
          };
    case 'loan_accepted':
      return payload.loan_type === 'gift'
        ? {
            title: 'Don accepté',
            body: `${who(payload.by_name)} a accepté ${quote(payload.book_title)}.`,
          }
        : {
            title: 'Prêt accepté',
            body: `${who(payload.by_name)} a accepté le prêt de ${quote(payload.book_title)}.`,
          };
    case 'loan_declined':
      return {
        title: payload.loan_type === 'gift' ? 'Don refusé' : 'Prêt refusé',
        body: `${who(payload.by_name)} a décliné ${quote(payload.book_title)}.`,
      };
    case 'loan_returned':
      return {
        title: 'Livre rendu',
        body: `${quote(payload.book_title)} est marqué comme rendu par ${who(payload.by_name, 'ton ami')}.`,
      };
    case 'friend_request':
      return {
        title: "Demande d'ami",
        body: `${who(payload.from_name)} veut devenir ton ami.`,
      };
    case 'friend_accepted':
      return {
        title: 'Nouvel ami',
        body: `${who(payload.by_name)} a accepté ta demande d'ami.`,
      };
    case 'loan_requested':
      return {
        title: "Demande d'emprunt",
        body: `${who(payload.by_name)} aimerait t'emprunter ${quote(payload.book_title)}.`,
      };
    case 'return_reminder': {
      const book = quote(payload.book_title);
      if (payload.to_lender === true) {
        return {
          title: 'Prêt en retard',
          body: `${who(payload.borrower_name, 'Ton emprunteur')} devait rendre ${book}.`,
        };
      }
      return payload.kind === 'due_tomorrow'
        ? {
            title: 'Retour demain',
            body: `${book} est à rendre demain à ${who(payload.lender_name, 'son propriétaire')}.`,
          }
        : {
            title: 'Livre en retard',
            body: `${book} devait être rendu à ${who(payload.lender_name, 'son propriétaire')}.`,
          };
    }
  }
}

/** Body of `POST /functions/v1/notify` (service only: database trigger and pg_cron). */
export const NotifyRequestSchema = z.object({
  source: z.enum(['trigger', 'cron']).optional(),
});
export type NotifyRequest = z.infer<typeof NotifyRequestSchema>;

export const NotifyResponseSchema = z.object({
  /** Notifications pushed to at least one device. */
  sent: z.number().int().nonnegative(),
  /** Given up (every device refused it, or too many attempts). */
  failed: z.number().int().nonnegative(),
  /** Left pending for a later attempt (Expo unreachable or rate limited). */
  retried: z.number().int().nonnegative(),
  /** Device tokens Expo reported as no longer registered, deleted. */
  invalidTokens: z.number().int().nonnegative(),
});
export type NotifyResponse = z.infer<typeof NotifyResponseSchema>;
