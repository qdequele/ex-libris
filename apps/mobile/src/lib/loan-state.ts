import type { LoanStatus, LoanType } from '@exlibris/shared';

/**
 * What a loan or a gift means on screen, for the lender and for the recipient. Pure. Statuses
 * are the shared `LoanStatus` (see `packages/shared/src/loans.ts`):
 *
 * - borrow request (Phase 4): `requested` (a friend asks my library) → `active` / `declined` /
 *   `cancelled` (the friend withdraws it);
 * - loan: `pending` (offered to a friend or by invite) → `active` → `returned`;
 * - gift: `pending` → `completed` (the copy changed library);
 * - a proposal can be `declined` (recipient) or `cancelled` (lender);
 * - to a name (someone without the app): a loan starts `active`, a gift is `completed` at once.
 */

export type LoanRole = 'lender' | 'borrower';

export type LoanLike = {
  type: LoanType;
  status: LoanStatus;
  /** `YYYY-MM-DD` or null. */
  due_date: string | null;
};

/** `my_loans` says on which side the caller is. */
export function roleOf(loan: { direction: 'lent' | 'borrowed' }): LoanRole {
  return loan.direction === 'lent' ? 'lender' : 'borrower';
}

export type LoanActions = {
  /** Lender: the book came back. */
  markReturned: boolean;
  /** Lender: withdraw a proposal nobody answered yet. */
  cancel: boolean;
  /** Recipient: accept or decline a proposal. */
  respond: boolean;
  /** Owning library: accept (optional due date) or decline a borrow request. */
  answerRequest: boolean;
  /** Borrower: withdraw my borrow request. */
  cancelRequest: boolean;
};

const NO_ACTION: LoanActions = {
  markReturned: false,
  cancel: false,
  respond: false,
  answerRequest: false,
  cancelRequest: false,
};

/** The actions offered to each side of a loan or a gift, by status. */
export function loanActions(loan: Pick<LoanLike, 'type' | 'status'>, role: LoanRole): LoanActions {
  switch (loan.status) {
    case 'requested':
      return role === 'lender'
        ? { ...NO_ACTION, answerRequest: true }
        : { ...NO_ACTION, cancelRequest: true };
    case 'pending':
      return role === 'lender' ? { ...NO_ACTION, cancel: true } : { ...NO_ACTION, respond: true };
    case 'active':
      // Only a loan is ever active; either side may record the return.
      return loan.type === 'loan' ? { ...NO_ACTION, markReturned: true } : NO_ACTION;
    default:
      // returned, completed, cancelled, declined, and any status newer than the app.
      return NO_ACTION;
  }
}

/**
 * A loan or gift still running: the copy cannot be lent or given again meanwhile. A borrow
 * request does not hold the copy (the owner may still lend, give or move it, which declines the
 * requests).
 */
export function isOpenLoan(loan: Pick<LoanLike, 'status'>): boolean {
  return loan.status === 'pending' || loan.status === 'active';
}

/** A borrow request waiting for the owning library's answer. */
export function isOpenRequest(loan: Pick<LoanLike, 'status'>): boolean {
  return loan.status === 'requested';
}

/** Lend and give are offered on a copy of mine, at home, with no open loan. */
export function canLendCopy(
  copy: { status: string },
  loans: readonly Pick<LoanLike, 'status'>[],
): boolean {
  return copy.status === 'home' && !loans.some(isOpenLoan);
}

/** Today's date in the device time zone, as `YYYY-MM-DD`. */
export function todayIso(now: Date = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/** Overdue: an active loan whose due date is before today (due today is not late yet). */
export function isOverdue(loan: LoanLike, today: string = todayIso()): boolean {
  if (loan.type !== 'loan' || loan.status !== 'active' || !loan.due_date) return false;
  return loan.due_date.slice(0, 10) < today;
}

/** Whole days between the due date and today (positive when late), or null. */
export function daysLate(loan: LoanLike, today: string = todayIso()): number | null {
  if (!isOverdue(loan, today) || !loan.due_date) return null;
  const due = Date.parse(`${loan.due_date.slice(0, 10)}T12:00:00Z`);
  const now = Date.parse(`${today}T12:00:00Z`);
  return Math.round((now - due) / 86_400_000);
}

/** The segments of the Mes prêts screen. */
export const LOAN_SEGMENTS = ['lent', 'borrowed', 'overdue'] as const;
export type LoanSegment = (typeof LOAN_SEGMENTS)[number];

export type SegmentedLoans<T> = {
  /** Proposals sent to me and borrow requests to my libraries, waiting for my answer. */
  toAnswer: T[];
  /** Lent or given by me, still open. */
  lent: T[];
  /** Lent to me and accepted, and my own borrow requests ("Demande envoyée"). */
  borrowed: T[];
  /** Late, on either side. */
  overdue: T[];
  /** Finished: returned, completed, cancelled, declined. */
  history: T[];
};

const NO_DUE = '9999-12-31';

/** A proposal offered to me, or a friend's request to borrow from my library. */
export function needsMyAnswer(loan: Pick<LoanLike, 'status'> & { direction: 'lent' | 'borrowed' }) {
  const role = roleOf(loan);
  return (
    (role === 'borrower' && loan.status === 'pending') ||
    (role === 'lender' && loan.status === 'requested')
  );
}

/**
 * Sorts my loans into the Mes prêts lists. Open loans by due date (soonest first, no date last),
 * then newest first; history newest first.
 */
export function segmentLoans<
  T extends LoanLike & { direction: 'lent' | 'borrowed'; created_at: string },
>(loans: readonly T[], today: string = todayIso()): SegmentedLoans<T> {
  const result: SegmentedLoans<T> = {
    toAnswer: [],
    lent: [],
    borrowed: [],
    overdue: [],
    history: [],
  };
  for (const loan of loans) {
    if (!isOpenLoan(loan) && !isOpenRequest(loan)) result.history.push(loan);
    else if (needsMyAnswer(loan)) result.toAnswer.push(loan);
    else {
      (roleOf(loan) === 'lender' ? result.lent : result.borrowed).push(loan);
      if (isOverdue(loan, today)) result.overdue.push(loan);
    }
  }
  const byDue = (a: T, b: T) => {
    const left = a.due_date ?? NO_DUE;
    const right = b.due_date ?? NO_DUE;
    return left < right ? -1 : left > right ? 1 : b.created_at.localeCompare(a.created_at);
  };
  const newest = (a: T, b: T) => b.created_at.localeCompare(a.created_at);
  result.lent.sort(byDue);
  result.borrowed.sort(byDue);
  result.overdue.sort(byDue);
  result.toAnswer.sort(newest);
  result.history.sort(newest);
  return result;
}
