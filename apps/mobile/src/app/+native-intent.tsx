import { parseInviteLink } from '@/lib/invite-code';
import { pendingInvite } from '@/lib/pending-invite';

/**
 * Invitation links (`exlibris://invite/{token}`, or `exp://…/--/invite/{token}` in Expo Go)
 * have no screen of their own: the token is kept and the main layout opens the join sheet as
 * soon as someone is signed in and onboarded. Other links go through unchanged.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  try {
    const token = parseInviteLink(path);
    if (token) {
      pendingInvite.set(token);
      // A cold start needs a route to open; a warm one stays where it is.
      return initial ? '/' : null;
    }
  } catch {
    // Fall through: never block a link on a parsing problem.
  }
  return path;
}
