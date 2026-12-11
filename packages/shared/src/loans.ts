import { z } from 'zod';
import { InviteSchema } from './invites.ts';

const Timestamp = z.string().min(1);
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const LOAN_TYPES = ['loan', 'gift'] as const;
export const LoanTypeSchema = z.enum(LOAN_TYPES);
export type LoanType = z.infer<typeof LoanTypeSchema>;

/**
 * - borrow request (Phase 4): `requested` (a friend asks the owning library, `request_loan`) →
 *   `active` (a member of that library accepts, `respond_to_loan_request`) / `declined` (a member
 *   declines; or automatically when the library lends, offers, gives, moves or deletes the copy,
 *   or accepts another request for it) / `cancelled` (the borrower withdraws it,
 *   `cancel_loan_request`, or it became invalid: unfriended, library made private, the friend
 *   through whom it was visible left it, the borrower joined it or deleted their account) /
 *   `expired` (unanswered for 14 days). A request does not block the copy: several friends may
 *   ask for the same copy (one request each); after a decline by a member the same person cannot
 *   ask that library for that book (any copy) for 7 days (`request_cooldown`), after withdrawing
 *   a request for 24 hours (`too_many_attempts`).
 * - loan: `pending` (offered to a friend or by invite) → `active` (accepted) → `returned`;
 *   `pending` → `declined` (recipient) or `cancelled` (lender).
 * - gift: `pending` → `completed` (accepted: the copy moved) / `declined` / `cancelled`.
 * - to a name (someone without the app): a loan starts `active`, a gift is `completed` at once.
 */
export const LOAN_STATUSES = [
  'requested',
  'pending',
  'active',
  'returned',
  'completed',
  'cancelled',
  'declined',
  /** A borrow request unanswered for 14 days (Phase 4). */
  'expired',
] as const;
export const LoanStatusSchema = z.enum(LOAN_STATUSES);
export type LoanStatus = z.infer<typeof LoanStatusSchema>;

export const LoanBookSchema = z.object({
  title: z.string(),
  authors: z.array(z.string()),
  cover_url: z.string().nullable(),
  work_key: z.string().nullable(),
});
export type LoanBook = z.infer<typeof LoanBookSchema>;

/**
 * A loan or gift, as returned by `lend_copy`, `respond_to_loan`, `cancel_loan`, `return_loan`
 * and `my_loans`. Names only, never other data of the other party.
 */
export const LoanSchema = z.object({
  id: z.guid(),
  type: LoanTypeSchema,
  status: LoanStatusSchema,
  copy_id: z.guid(),
  /**
   * Snapshot taken when the loan was created. `cover_url`: an Open Library cover only (never a
   * Storage path of the lending library), else null.
   */
  book: LoanBookSchema,
  from_household_id: z.guid(),
  /** The lender's library ("Bibliothèque de Quentin"). */
  from_household_name: z.string().nullable(),
  /**
   * Who lent it (the user who called `lend_copy`, or who accepted a borrow request; null while
   * `requested`).
   */
  lender_user_id: z.guid().nullable(),
  lender_name: z.string().nullable(),
  /** The recipient with the app (null for a name, or an invite not accepted yet). */
  to_user_id: z.guid().nullable(),
  /** Recipient display name, or the free-text name (`p_to_name`). Null: invite not accepted. */
  borrower_name: z.string().nullable(),
  /** The recipient's library, set when accepted. */
  to_household_id: z.guid().nullable(),
  to_household_name: z.string().nullable(),
  due_date: DateOnly.nullable(),
  started_at: Timestamp.nullable(),
  ended_at: Timestamp.nullable(),
  created_at: Timestamp,
  note: z.string().nullable(),
  /** Active loan whose due date is past. */
  overdue: z.boolean(),
  /** The caller lent it (`lent`) or received it (`borrowed`). */
  direction: z.enum(['lent', 'borrowed']),
  /** Pending invitation of a loan / gift made without recipient (lender side only). */
  invite: InviteSchema.nullable(),
});
export type Loan = z.infer<typeof LoanSchema>;

/** `lend_copy(...)`: the loan, and the invitation to share when no recipient was given. */
export const LendCopyResultSchema = z.object({
  loan: LoanSchema,
  invite: InviteSchema.nullable(),
});
export type LendCopyResult = z.infer<typeof LendCopyResultSchema>;

/**
 * `my_loans()`:
 * - `lent`: requested, pending and active loans / gifts of the caller's libraries (newest
 *   first; `requested`: a friend asks, answer with `respond_to_loan_request`);
 * - `borrowed`: the caller's own requests, pending offers to the caller (to accept or decline)
 *   and active loans to the caller or to one of their libraries ("Prêtés par mes amis");
 * - `history`: ended ones on either side (returned, completed, cancelled, declined, expired), at
 *   most 100, most recently ended first.
 */
export const MyLoansSchema = z.object({
  lent: z.array(LoanSchema),
  borrowed: z.array(LoanSchema),
  history: z.array(LoanSchema),
});
export type MyLoans = z.infer<typeof MyLoansSchema>;

export const COPY_EVENT_TYPES = [
  'added',
  'lent',
  'returned',
  'given',
  'received',
  'moved',
] as const;
export const CopyEventTypeSchema = z.enum(COPY_EVENT_TYPES);
export type CopyEventType = z.infer<typeof CopyEventTypeSchema>;

const ProvenancePartySchema = z.object({
  /** Library name (current name, or the name it had at the time if it no longer exists). */
  household_name: z.string().nullable(),
  /** Person: who added / lent / gave, or the borrower / recipient (display name at the time). */
  person_name: z.string().nullable(),
});

/**
 * One step of `copy_provenance(p_copy_id)`, oldest first:
 * - `added`: entered `to` (person = who added it);
 * - `lent`: from `from` (lender) to `to` (borrower); `returned`: from the borrower back;
 * - `given` then `received` (same `loan_id`, same time) for a gift to someone with the app:
 *   render one line ("Offert par Claire") from either; `given` alone for a gift to a name.
 */
export const CopyEventSchema = z.object({
  id: z.guid(),
  type: CopyEventTypeSchema,
  at: Timestamp,
  loan_id: z.guid().nullable(),
  loan_type: LoanTypeSchema.nullable(),
  from: ProvenancePartySchema,
  to: ProvenancePartySchema,
});
export type CopyEvent = z.infer<typeof CopyEventSchema>;
export const CopyProvenanceSchema = z.array(CopyEventSchema);

/** A row of `copy_borrowers(p_copy_ids)`: active loans of copies of the caller's libraries. */
export const CopyBorrowerSchema = z.object({
  copy_id: z.guid(),
  loan_id: z.guid(),
  borrower_name: z.string().nullable(),
  since: Timestamp,
  due_date: DateOnly.nullable(),
});
export type CopyBorrower = z.infer<typeof CopyBorrowerSchema>;

/**
 * `borrowed_copy(p_copy_id)`: a copy lent to the caller or one of the caller's libraries (active
 * loan). The borrower no longer reads the `copies` row itself: no location, no member ids.
 * Errors: `copy_not_found` (PT404) when the caller does not borrow it.
 */
export const BorrowedCopySchema = z.object({
  id: z.guid(),
  work_key: z.string(),
  ol_work_id: z.string().nullable(),
  ol_edition_id: z.string().nullable(),
  isbn: z.string().nullable(),
  title: z.string(),
  authors: z.array(z.string()),
  cover_url: z.string().nullable(),
  status: z.enum(['home', 'lent_out', 'given_away']),
  owner_library_name: z.string().nullable(),
  lender_name: z.string().nullable(),
  loan: LoanSchema,
});
export type BorrowedCopy = z.infer<typeof BorrowedCopySchema>;
