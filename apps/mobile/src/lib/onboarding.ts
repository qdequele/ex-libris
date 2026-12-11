import type { Profile } from '@exlibris/shared';

/**
 * First run: the sign-up trigger created the profile and nothing has updated it since
 * (`updated_at` equals `created_at`). Confirming the onboarding updates the profile, which
 * bumps `updated_at`, so the onboarding shows once per account, on any device.
 */
export function needsOnboarding(profile: Pick<Profile, 'created_at' | 'updated_at'>): boolean {
  return Date.parse(profile.updated_at) === Date.parse(profile.created_at);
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
