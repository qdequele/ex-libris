import { HttpError } from './errors.ts';

export type EnvGetter = (name: string) => string | undefined;

/**
 * Reads the given variables, or fails with `misconfigured` naming the missing ones (names only,
 * never values).
 */
export function requireEnv<const K extends string>(
  get: EnvGetter,
  names: readonly K[],
): Record<K, string> {
  const values = {} as Record<K, string>;
  const missing: string[] = [];
  for (const name of names) {
    const value = get(name)?.trim();
    if (value) values[name] = value;
    else missing.push(name);
  }
  if (missing.length > 0) {
    console.error(`Missing environment variables: ${missing.join(', ')}`);
    throw new HttpError(500, 'misconfigured', 'The function is not configured');
  }
  return values;
}

export function optionalEnv(get: EnvGetter, name: string, fallback: string): string {
  return get(name)?.trim() || fallback;
}
