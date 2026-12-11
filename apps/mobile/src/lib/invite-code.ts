/**
 * Invitation codes and links. Every invite has a long token (carried by the link
 * `exlibris://invite/{token}`) and a short code to type. Pure.
 */

export const INVITE_SCHEME = 'exlibris';

/** The link shared with an invitation. */
export function inviteLink(token: string): string {
  return `${INVITE_SCHEME}://invite/${encodeURIComponent(token)}`;
}

/**
 * A typed or pasted code as the server expects it: no spaces, dashes, dots or underscores,
 * upper case. "k7qm-2xpa " and "K7QM 2XPA" are the same code.
 */
export function normalizeInviteCode(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/[\s\-‐‑‒–—_.·]/g, '')
    .toUpperCase();
}

/** A code shown to be read aloud or copied: groups of four ("K7QM 2XPA"). */
export function formatInviteCode(code: string): string {
  const clean = normalizeInviteCode(code);
  return clean.match(/.{1,4}/g)?.join(' ') ?? clean;
}

const TOKEN_CHARS = /^[A-Za-z0-9_-]+$/;

/**
 * The token of an invitation link, or null. Accepts the app link (`exlibris://invite/T`,
 * `exlibris:///invite/T`), the Expo Go form (`exp://host:8081/--/invite/T`), a web link ending
 * in `/invite/T` and a bare path (`/invite/T`, what expo-router hands to `+native-intent`).
 * A query string or fragment is ignored.
 */
export function parseInviteLink(input: string): string | null {
  const value = input.trim();
  if (value === '') return null;
  if (/\s/.test(value)) return null;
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
 * What the person typed or pasted in "J'ai un code d'invitation": a whole link gives its token,
 * anything else is a code. Null when nothing usable is left.
 */
export function parseInviteInput(
  input: string,
): { kind: 'token'; value: string } | { kind: 'code'; value: string } | null {
  const token = parseInviteLink(input);
  if (token) return { kind: 'token', value: token };
  const code = normalizeInviteCode(input);
  if (code.length < 4 || !/^[A-Z0-9]+$/.test(code)) return null;
  return { kind: 'code', value: code };
}
