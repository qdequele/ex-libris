import type { NotificationType } from '@exlibris/shared';

import { strings } from '../strings';

/**
 * The line of a notification in the in-app list, in the app's voice (tutoiement). Missing payload
 * fields fall back to neutral words, a type the app does not know yet to a generic line. Pure.
 */
export function notificationLine(
  type: NotificationType | (string & {}),
  payload: Record<string, unknown>,
): string {
  const line = rawLine(type, payload);
  return line.charAt(0).toLocaleUpperCase('fr-FR') + line.slice(1);
}

function rawLine(type: string, payload: Record<string, unknown>): string {
  const text = (key: string) => {
    const value = payload[key];
    return typeof value === 'string' && value !== '' ? value : null;
  };
  const who = (key: string, fallback: string = strings.notifications.someone) =>
    text(key) ?? fallback;
  const book = () => {
    const title = text('book_title');
    return title ? strings.notifications.quoted(title) : strings.notifications.aBook;
  };
  const t = strings.notifications.text;
  const gift = payload.loan_type === 'gift';
  switch (type) {
    case 'invite_accepted':
      return t.invite_accepted(who('by_name'));
    case 'household_joined':
      return t.household_joined(who('member_name'), text('household_name'));
    case 'loan_received':
      return gift
        ? t.gift_offered(who('from_name'), book())
        : t.loan_offered(who('from_name'), book());
    case 'loan_accepted':
      return gift
        ? t.gift_accepted(who('by_name'), book())
        : t.loan_accepted(who('by_name'), book());
    case 'loan_declined':
      return t.loan_declined(who('by_name'), book());
    case 'loan_returned':
      return t.loan_returned(who('by_name', strings.notifications.yourFriend), book());
    case 'return_reminder':
      if (payload.to_lender === true) {
        return t.overdue_lender(book(), who('borrower_name', strings.notifications.borrower));
      }
      return payload.kind === 'due_tomorrow'
        ? t.due_tomorrow(book(), who('lender_name', strings.notifications.owner))
        : t.overdue(book(), who('lender_name', strings.notifications.owner));
    default:
      return t.unknown;
  }
}
