/**
 * First run: the profile has no `onboarded_at` yet. Finishing the onboarding sets it through
 * `update_my_profile(p_onboarded => true)`, so the onboarding shows once per account, on any
 * device.
 */
export function needsOnboarding(context: {
  profile: unknown;
  onboardedAt: string | null;
}): boolean {
  return context.profile !== null && context.onboardedAt === null;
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
