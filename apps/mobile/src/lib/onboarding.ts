/**
 * First run: the profile has no `onboarded_at` yet. Finishing the onboarding sets it through
 * `update_my_profile(p_onboarded => true)`, so the onboarding shows once per account, on any
 * device.
 */
export function needsOnboarding(context: {
  profile: { onboarded_at?: string | null } | null;
}): boolean {
  return context.profile !== null && !context.profile.onboarded_at;
}

let pendingScanStart = false;

/** "Commencer le scan" at the end of the onboarding: the main screen opens the scan once. */
export function requestScanAfterOnboarding(): void {
  pendingScanStart = true;
}

export function takePendingScanStart(): boolean {
  const pending = pendingScanStart;
  pendingScanStart = false;
  return pending;
}

/** What `isUnusedDefaultLibrary` looks at: the library from `get_my_context` and its contents. */
export type DefaultLibraryCheck = {
  library: {
    role: string;
    my_member_id: string;
    members: readonly { id: string }[];
  };
  copies: number;
  customBooks: number;
};

/**
 * The library created at sign-up is still untouched: the caller owns it, is its only member (no
 * other account, no managed profile), and it holds no copy and no book saved hors catalogue.
 * Only then may joining another library during the onboarding remove it.
 */
export function isUnusedDefaultLibrary({ library, copies, customBooks }: DefaultLibraryCheck) {
  return (
    library.role === 'owner' &&
    library.members.every((member) => member.id === library.my_member_id) &&
    copies === 0 &&
    customBooks === 0
  );
}
