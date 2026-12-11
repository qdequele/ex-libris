/**
 * What a loan or a gift means on screen, for the lender and for the borrower. Pure: the
 * statuses come from `loans.status`, the dates are `YYYY-MM-DD` (due date) or ISO timestamps.
 *
 * - A loan to a friend is `pending` until they accept, then `active`, then `returned`.
 * - A loan to someone without the app (a name only) is `active` at once.
 * - A gift to a friend is `pending`, then `completed` when accepted (the copy changes
 *   household); a gift to a name is `completed` at once.
 * - Either can be `cancelled` (by the lender while pending, or declined by the recipient).
 */

export type LoanType = 'loan' | 'gift';
export type LoanStatus = 'pending' | 'active' | 'returned' | 'completed' | 'cancelled';
export type LoanRole = 'lender' | 'borrower';

export type LoanLike = {
  type: LoanType;
  status: LoanStatus;
  due_date: string | null;
};

export type LoanActions = {
  /** Lender: the book came back. */
  markReturned: boolean;
  /** Lender: withdraw a proposal nobody answered yet. */
  cancel: boolean;
  /** Recipient: accept or decline a proposal. */
  respond: boolean;
};

const NO_ACTION: LoanActions = { markReturned: false, cancel: false, respond: false };

/** The actions offered to each side of a loan or a gift, by status. */
export function loanActions(loan: Pick<LoanLike, 'type' | 'status'>, role: LoanRole): LoanActions {
  switch (loan.status) {
    case 'pending':
      return role === 'lender' ? { ...NO_ACTION, cancel: true } : { ...NO_ACTION, respond: true };
    case 'active':
      // Only a loan is ever active; the lender records the return.
      return role === 'lender' && loan.type === 'loan'
        ? { ...NO_ACTION, markReturned: true }
        : NO_ACTION;
    case 'returned':
    case 'completed':
    case 'cancelled':
      return NO_ACTION;
  }
}

/** A loan or gift still running: the copy cannot be lent or given again meanwhile. */
export function isOpenLoan(loan: Pick<LoanLike, 'status'>): boolean {
  return loan.status === 'pending' || loan.status === 'active';
}

/** Lend and give are offered on a copy at home with no open loan. */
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

/** The segments of the Prêts tab. */
export type LoanSegment = 'lent' | 'borrowed' | 'overdue';

export type SegmentedLoans<T> = {
  /** Proposals sent to me, waiting for my answer. */
  toAnswer: T[];
  lent: T[];
  borrowed: T[];
  /** Lent by me and late. */
  overdue: T[];
  /** Finished: returned, completed, cancelled. */
  history: T[];
};

/**
 * Sorts my loans into the tab's lists. `role` says on which side of each loan I am. Open loans
 * by due date (soonest first, no date last), history newest first.
 */
export function segmentLoans<T extends LoanLike & { role: LoanRole; created_at: string }>(
  loans: readonly T[],
  today: string = todayIso(),
): SegmentedLoans<T> {
  const result: SegmentedLoans<T> = {
    toAnswer: [],
    lent: [],
    borrowed: [],
    overdue: [],
    history: [],
  };
  for (const loan of loans) {
    if (!isOpenLoan(loan)) result.history.push(loan);
    else if (loan.role === 'borrower' && loan.status === 'pending') result.toAnswer.push(loan);
    else if (loan.role === 'lender') {
      result.lent.push(loan);
      if (isOverdue(loan, today)) result.overdue.push(loan);
    } else result.borrowed.push(loan);
  }
  const byDue = (a: T, b: T) =>
    (a.due_date ?? '9999') < (b.due_date ?? '9999')
      ? -1
      : (a.due_date ?? '9999') > (b.due_date ?? '9999')
        ? 1
        : b.created_at.localeCompare(a.created_at);
  result.lent.sort(byDue);
  result.borrowed.sort(byDue);
  result.overdue.sort(byDue);
  result.toAnswer.sort((a, b) => b.created_at.localeCompare(a.created_at));
  result.history.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return result;
}
