import { NOTIFICATION_TYPES, notificationText, type NotificationType } from '@exlibris/shared';

import { strings } from '../strings';

/**
 * Title and body of a notification in the in-app list: the shared `notificationText` (the same
 * words as the push, tutoiement), with typographic apostrophes; a type the app does not know yet
 * gets a generic line. Pure.
 */
export function notificationLine(
  type: string,
  payload: Record<string, unknown>,
): { title: string; body: string } {
  if (!isKnownType(type)) {
    return { title: strings.notifications.unknownTitle, body: strings.notifications.text.unknown };
  }
  const { title, body } = notificationText(type, payload);
  return { title: typographic(title), body: typographic(body) };
}

export function isKnownType(type: string): type is NotificationType {
  return (NOTIFICATION_TYPES as readonly string[]).includes(type);
}

const typographic = (text: string) => text.replace(/'/g, '’');
