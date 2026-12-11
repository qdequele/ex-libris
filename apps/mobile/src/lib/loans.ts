import {
  BorrowedCopySchema,
  CopyProvenanceSchema,
  LendCopyResultSchema,
  LoanSchema,
  MyLoansSchema,
  type BorrowedCopy,
  type CopyEvent,
  type LendCopyResult,
  type Loan,
  type LoanType,
  type MyLoans,
} from '@exlibris/shared';

import { callRpc } from './rpc';

/** Loans and gifts of copies, and the provenance of a copy. */

export type LendInput = {
  copyId: string;
  type: LoanType;
  /** A friend with the app. */
  toUserId?: string;
  /** Someone without the app (free text). */
  toName?: string;
  /** `YYYY-MM-DD`, loans only. */
  dueDate?: string;
  note?: string;
};

/**
 * Lends or gives a copy. With neither a friend nor a name, the result carries an invitation to
 * share (`invite`).
 */
export function lendCopy(input: LendInput): Promise<LendCopyResult> {
  return callRpc(
    'lend_copy',
    {
      p_copy_id: input.copyId,
      p_type: input.type,
      p_to_user_id: input.toUserId ?? null,
      p_to_name: input.toName ?? null,
      p_due_date: input.type === 'loan' ? (input.dueDate ?? null) : null,
      p_note: input.note ?? null,
    },
    LendCopyResultSchema,
  );
}

export function respondToLoan(loanId: string, accept: boolean): Promise<Loan> {
  return callRpc('respond_to_loan', { p_loan_id: loanId, p_accept: accept }, LoanSchema);
}

export function returnLoan(loanId: string): Promise<Loan> {
  return callRpc('return_loan', { p_loan_id: loanId }, LoanSchema);
}

export function cancelLoan(loanId: string): Promise<Loan> {
  return callRpc('cancel_loan', { p_loan_id: loanId }, LoanSchema);
}

export function fetchMyLoans(signal?: AbortSignal): Promise<MyLoans> {
  return callRpc('my_loans', {}, MyLoansSchema, signal);
}

/** Every loan of mine, both sides and history, in one list. */
export function allLoans(loans: MyLoans): Loan[] {
  return [...loans.lent, ...loans.borrowed, ...loans.history];
}

export function fetchProvenance(copyId: string, signal?: AbortSignal): Promise<CopyEvent[]> {
  return callRpc('copy_provenance', { p_copy_id: copyId }, CopyProvenanceSchema, signal);
}

/**
 * A copy lent to me (active loan): the book, its library and lender, and the loan. The borrower
 * cannot read the `copies` row itself. `copy_not_found` when I do not borrow it (any more).
 */
export function fetchBorrowedCopy(copyId: string, signal?: AbortSignal): Promise<BorrowedCopy> {
  return callRpc('borrowed_copy', { p_copy_id: copyId }, BorrowedCopySchema, signal);
}
