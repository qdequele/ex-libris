/** Loose e-mail check: the server has the last word, this only catches obvious typos. */
export function isPlausibleEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim());
}

/** Keeps the digits of a one-time code, at most `length`. */
export function sanitizeOtp(value: string, length = 6): string {
  return value.replace(/\D/g, '').slice(0, length);
}

/** A display or household name: trimmed, 1 to 100 characters (the database rule). */
export function cleanName(value: string): string | null {
  const name = value.trim().replace(/\s+/g, ' ');
  return name.length >= 1 && name.length <= 100 ? name : null;
}
