import type { Profile } from '@exlibris/shared';

/**
 * First run: the sign-up trigger created the profile and nothing has updated it since
 * (`updated_at` equals `created_at`). Confirming the onboarding updates the profile, which
 * bumps `updated_at`, so the onboarding shows once per account, on any device.
 */
export function needsOnboarding(profile: Pick<Profile, 'created_at' | 'updated_at'>): boolean {
  return Date.parse(profile.updated_at) === Date.parse(profile.created_at);
}
