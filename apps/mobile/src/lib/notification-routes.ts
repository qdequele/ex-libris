import type { NotificationType } from '@exlibris/shared';

/**
 * Where an in-app notification leads when tapped (types and payloads: shared
 * `notifications.ts`). Pure: the screen pushes the returned route.
 */

export type NotificationLike = {
  type: NotificationType;
  payload: Record<string, unknown>;
};

export type NotificationRoute =
  | { pathname: '/loans'; params?: { segment: 'lent' | 'borrowed' | 'overdue' } }
  | { pathname: '/settings/library'; params?: { householdId: string } };

const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);

export function routeForNotification(notification: NotificationLike): NotificationRoute | null {
  const { payload } = notification;
  switch (notification.type) {
    case 'household_joined': {
      const householdId = text(payload.household_id);
      return householdId
        ? { pathname: '/settings/library', params: { householdId } }
        : { pathname: '/settings/library' };
    }
    case 'invite_accepted':
      // A household invite opens the library's members; a friend invite has no screen yet.
      return payload.invite_type === 'household' ? { pathname: '/settings/library' } : null;
    // A proposal to answer: the requests are on top of the Prêts tab.
    case 'loan_received':
      return { pathname: '/loans' };
    // Answers and returns, for the lender.
    case 'loan_accepted':
    case 'loan_declined':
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
