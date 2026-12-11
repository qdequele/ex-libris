import { parseInviteInput as parseSharedInviteInput } from '@exlibris/shared';

/**
 * Invitation links as the app receives them. Every invite has a long token (carried by the link
 * `exlibris://invite/{token}`) and a short code to type; the shared module (`invites.ts`) owns
 * the code format (`normalizeInviteCode`, `formatInviteCode`, `inviteLink`). This module adds
 * the link forms of Expo Go and of expo-router. Pure.
 */

const TOKEN_CHARS = /^[A-Za-z0-9_-]+$/;

/**
 * The token of an invitation link, or null. Accepts the app link (`exlibris://invite/T`,
 * `exlibris:///invite/T`), the Expo Go form (`exp://host:8090/--/invite/T`), a web link ending
 * in `/invite/T` and a bare path (`/invite/T`, what expo-router hands to `+native-intent`).
 * A query string or fragment is ignored.
 */
export function parseInviteLink(input: string): string | null {
  const value = input.trim();
  if (value === '' || /\s/.test(value)) return null;
  const withoutQuery = value.split(/[?#]/)[0] ?? '';
  // `exlibris://invite/T`: `invite` is the host; otherwise it is the last path segment but one.
  const match = /(?:^|\/)invite\/([^/]+)\/?$/.exec(withoutQuery);
  if (!match?.[1]) return null;
  let token: string;
  try {
    token = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  return TOKEN_CHARS.test(token) ? token : null;
}

/**
 * What the person typed or pasted in "J'ai un code d'invitation", as `preview_invite` and
 * `accept_invite` take it: the token of a pasted link (any form), else the normalised code.
 * Null when the text is neither.
 */
export function parseInviteInput(input: string): string | null {
  return parseInviteLink(input) ?? parseSharedInviteInput(input);
}
