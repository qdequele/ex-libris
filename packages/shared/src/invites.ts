import { z } from 'zod';

/** Postgres `timestamptz` as returned in jsonb (ISO 8601 with offset). */
const Timestamp = z.string().min(1);
/** Postgres `date` (`YYYY-MM-DD`). */
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const INVITE_TYPES = ['household', 'loan', 'gift', 'friend'] as const;
export const InviteTypeSchema = z.enum(INVITE_TYPES);
export type InviteType = z.infer<typeof InviteTypeSchema>;

export const INVITE_STATUSES = ['pending', 'accepted', 'revoked', 'expired'] as const;
export const InviteStatusSchema = z.enum(INVITE_STATUSES);
export type InviteStatus = z.infer<typeof InviteStatusSchema>;

/** Alphabet of the short codes: no I, L, O, 0 or 1 (unambiguous when read aloud or typed). */
export const INVITE_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const INVITE_CODE_LENGTH = 10;
export const INVITE_TOKEN_REGEX = /^[0-9a-f]{48}$/;
export const INVITE_LINK_PREFIX = 'exlibris://invite/';

/**
 * An invitation as seen by its creator (`create_*_invite`, `lend_copy`, `my_invites`,
 * `revoke_invite`). Share `inviteLink(token)` or the `code` (display it with `formatInviteCode`).
 */
export const InviteSchema = z.object({
  id: z.guid(),
  type: InviteTypeSchema,
  /** 48 hex characters, for `exlibris://invite/{token}`. */
  token: z.string().regex(INVITE_TOKEN_REGEX),
  /** 10 characters of `INVITE_CODE_ALPHABET`, stored without separator. */
  code: z.string().length(INVITE_CODE_LENGTH),
  status: InviteStatusSchema,
  expires_at: Timestamp,
  created_at: Timestamp,
  /** The library (household / loan / gift invites); null for a friend invite. */
  household_id: z.guid().nullable(),
  /** The pending loan or gift (loan / gift invites). */
  loan_id: z.guid().nullable(),
});
export type Invite = z.infer<typeof InviteSchema>;

/** An entry of `my_invites()`: pending invitations of the caller, newest first. */
export const MyInviteSchema = InviteSchema.extend({
  household_name: z.string().nullable(),
  book_title: z.string().nullable(),
});
export type MyInvite = z.infer<typeof MyInviteSchema>;
export const MyInvitesSchema = z.array(MyInviteSchema);

export const InviteBookSchema = z.object({
  title: z.string(),
  authors: z.array(z.string()),
  cover_url: z.string().nullable(),
});
export type InviteBook = z.infer<typeof InviteBookSchema>;

/**
 * `preview_invite(p_token_or_code)`: what an invitation is, without accepting it. Only names and
 * the book snapshot are disclosed. Expired, revoked or accepted invites are previewed too
 * (`status`); an unknown token or code is a 404 `invite_not_found`.
 */
export const InvitePreviewSchema = z.object({
  id: z.guid(),
  type: InviteTypeSchema,
  status: InviteStatusSchema,
  expires_at: Timestamp,
  /** The caller created it (cannot accept it). */
  is_own: z.boolean(),
  /** The caller already accepted it (accepting again is harmless). */
  accepted_by_me: z.boolean(),
  inviter: z.object({ display_name: z.string(), avatar_url: z.string().nullable() }),
  /** The library to join (household), or the lender's library (loan / gift); null for friend. */
  household: z.object({ name: z.string(), members_count: z.number().int() }).nullable(),
  /** Loan / gift invites only. */
  loan: z
    .object({
      type: z.enum(['loan', 'gift']),
      due_date: DateOnly.nullable(),
      note: z.string().nullable(),
      book: InviteBookSchema,
    })
    .nullable(),
});
export type InvitePreview = z.infer<typeof InvitePreviewSchema>;

/**
 * `accept_invite(p_token_or_code, p_household_id?)`:
 * - household: the caller joined `household_id` (role member), now their active library;
 * - friend: the caller and `friend_user_id` are friends;
 * - loan / gift: the loan is linked to the caller and accepted right away into `household_id`
 *   (`p_household_id`, default the active library): an active loan, or a completed gift (the copy
 *   moved to that library). The lender becomes a friend.
 * `already_accepted`: the caller had accepted it before (nothing changed).
 */
export const AcceptInviteResultSchema = z.object({
  invite_id: z.guid(),
  type: InviteTypeSchema,
  already_accepted: z.boolean(),
  household_id: z.guid().nullable(),
  loan_id: z.guid().nullable(),
  friend_user_id: z.guid().nullable(),
});
export type AcceptInviteResult = z.infer<typeof AcceptInviteResultSchema>;

/** Upper case, separators and spaces removed: what `accept_invite` compares. */
export function normalizeInviteCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** `ABCDE-FGHJK`. */
export function formatInviteCode(code: string): string {
  const normalized = normalizeInviteCode(code);
  return normalized.length === INVITE_CODE_LENGTH
    ? `${normalized.slice(0, 5)}-${normalized.slice(5)}`
    : normalized;
}

export function inviteLink(token: string): string {
  return `${INVITE_LINK_PREFIX}${token}`;
}

/**
 * The token of an `exlibris://invite/{token}` link, or the normalised code when the text is a
 * code; null otherwise. The result goes to `preview_invite` / `accept_invite`.
 */
export function parseInviteInput(value: string): string | null {
  const trimmed = value.trim();
  const link = /^exlibris:\/\/invite\/([0-9a-f]{48})\/?$/i.exec(trimmed);
  if (link?.[1]) return link[1].toLowerCase();
  if (INVITE_TOKEN_REGEX.test(trimmed)) return trimmed;
  const code = normalizeInviteCode(trimmed);
  if (code.length !== INVITE_CODE_LENGTH) return null;
  for (const char of code) if (!INVITE_CODE_ALPHABET.includes(char)) return null;
  return code;
}
