import { isKnownType } from './notification-text';

/**
 * Where an in-app notification leads when tapped (types and payloads: shared
 * `notifications.ts`). Pure: the screen pushes the returned route. A type the app does not know
 * leads nowhere.
 */

export type NotificationLike = {
  type: string;
  payload: Record<string, unknown>;
};

export type NotificationRoute =
  | { pathname: '/loans'; params?: { segment: 'lent' | 'borrowed' | 'overdue' } }
  | { pathname: '/settings/library'; params?: { householdId: string } };

const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);

/**
 * `loanDirection`: my side of a loan, when the app knows it (from `my_loans`). `loan_accepted` and
 * `loan_declined` go to the lender of an offer, but to the borrower of a borrow request; the
 * payload does not say which.
 */
export function routeForNotification(
  notification: NotificationLike,
  loanDirection: (loanId: string) => 'lent' | 'borrowed' | null = () => null,
): NotificationRoute | null {
  const { payload, type } = notification;
  if (!isKnownType(type)) return null;
  switch (type) {
    case 'household_joined': {
      const householdId = text(payload.household_id);
      return householdId
        ? { pathname: '/settings/library', params: { householdId } }
        : { pathname: '/settings/library' };
    }
    case 'invite_accepted':
      // A household invite opens the library's members; friends have no screen yet.
      return payload.invite_type === 'household' ? { pathname: '/settings/library' } : null;
    case 'friend_request':
    case 'friend_accepted':
      return null;
    // A proposal or a borrow request to answer: "À accepter" is on top of the Prêts tab.
    case 'loan_received':
    case 'loan_requested':
      return { pathname: '/loans' };
    // Answers: to my offer (lent), or to my borrow request (borrowed).
    case 'loan_accepted':
    case 'loan_declined': {
      const loanId = text(payload.loan_id);
      const side = loanId ? loanDirection(loanId) : null;
      return { pathname: '/loans', params: { segment: side ?? 'lent' } };
    }
    case 'loan_returned':
      return { pathname: '/loans', params: { segment: 'lent' } };
    case 'return_reminder':
      if (payload.kind === 'overdue') return { pathname: '/loans', params: { segment: 'overdue' } };
      return {
        pathname: '/loans',
        params: { segment: payload.to_lender === true ? 'lent' : 'borrowed' },
      };
  }
}
