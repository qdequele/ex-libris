/**
 * Where an in-app notification leads when tapped. Pure: the screen pushes the returned route.
 */

export type NotificationLike = {
  type: string;
  /** Ids carried by the notification (any may be missing). */
  data: {
    copy_id?: string | null;
    loan_id?: string | null;
    household_id?: string | null;
  };
};

export type NotificationRoute =
  | { pathname: '/library/[copyId]'; params: { copyId: string } }
  | { pathname: '/loans'; params?: { segment: 'lent' | 'borrowed' | 'overdue' } }
  | { pathname: '/settings/library'; params?: { householdId: string } };

/** Notification types the app knows. Anything else is listed but leads nowhere. */
export const NOTIFICATION_TYPES = [
  'invite_accepted',
  'member_joined',
  'loan_proposed',
  'gift_proposed',
  'loan_accepted',
  'loan_declined',
  'gift_accepted',
  'gift_declined',
  'loan_returned',
  'loan_due_soon',
  'loan_overdue',
  'friend_added',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export function isKnownNotificationType(type: string): type is NotificationType {
  return (NOTIFICATION_TYPES as readonly string[]).includes(type);
}

export function routeForNotification(notification: NotificationLike): NotificationRoute | null {
  const { data } = notification;
  if (!isKnownNotificationType(notification.type)) return null;
  switch (notification.type) {
    case 'invite_accepted':
    case 'member_joined':
      return data.household_id
        ? { pathname: '/settings/library', params: { householdId: data.household_id } }
        : { pathname: '/settings/library' };
    // Proposals to answer, and reminders to the borrower: the Prêts tab.
    case 'loan_proposed':
    case 'gift_proposed':
      return { pathname: '/loans' };
    case 'loan_due_soon':
      return { pathname: '/loans', params: { segment: 'borrowed' } };
    case 'loan_overdue':
      return { pathname: '/loans', params: { segment: 'overdue' } };
    // Answers and returns, for the lender: the copy itself.
    case 'loan_accepted':
    case 'loan_declined':
    case 'gift_declined':
    case 'loan_returned':
      return data.copy_id
        ? { pathname: '/library/[copyId]', params: { copyId: data.copy_id } }
        : { pathname: '/loans', params: { segment: 'lent' } };
    // The copy now belongs to the recipient's library: nothing left to open on my side.
    case 'gift_accepted':
      return { pathname: '/loans' };
    case 'friend_added':
      return null;
  }
}
