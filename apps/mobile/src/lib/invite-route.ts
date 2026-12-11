import type { Invite } from '@exlibris/shared';

/** Params of the invite-share sheet for a fresh invitation. */
export function inviteShareParams(invite: Invite, bookTitle?: string) {
  return {
    pathname: '/invite-share' as const,
    params: {
      token: invite.token,
      code: invite.code,
      expiresAt: invite.expires_at,
      type: invite.type,
      ...(bookTitle ? { bookTitle } : {}),
    },
  };
}
