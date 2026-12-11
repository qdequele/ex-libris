/**
 * Sign in with Apple returns the user's name only the first time. It is kept in memory for the
 * onboarding, which prefills the display name with it.
 */
let appleGivenName: string | null = null;

export function rememberAppleName(name: string | null): void {
  if (name?.trim()) appleGivenName = name.trim();
}

export function takeAppleName(): string | null {
  const name = appleGivenName;
  appleGivenName = null;
  return name;
}
