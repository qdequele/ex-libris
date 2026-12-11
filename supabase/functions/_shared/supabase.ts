import { fetchWithTimeout } from './http.ts';
import { HttpError, unauthorized, upstreamError } from './errors.ts';

export interface SupabaseConfig {
  /** `SUPABASE_URL`, injected by the edge runtime (`http://kong:8000` locally). */
  url: string;
  /** `SUPABASE_ANON_KEY`. */
  anonKey: string;
  /** `SUPABASE_SERVICE_ROLE_KEY`; only the functions that need it read it. */
  serviceRoleKey?: string;
  fetch: typeof fetch;
}

const TIMEOUT_MS = 10_000;

/** Headers for a project API key: a legacy JWT key also goes in Authorization, an `sb_` key does not. */
function keyHeaders(key: string): Record<string, string> {
  return key.startsWith('sb_') ? { apikey: key } : { apikey: key, Authorization: `Bearer ${key}` };
}

export function bearerToken(request: Request): string {
  const header = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match?.[1]) throw unauthorized();
  return match[1];
}

export interface AuthUser {
  id: string;
}

/** Validates the caller's access token with Supabase Auth. */
export async function getUser(config: SupabaseConfig, accessToken: string): Promise<AuthUser> {
  const response = await fetchWithTimeout(
    config.fetch,
    `${config.url}/auth/v1/user`,
    { headers: { apikey: config.anonKey, Authorization: `Bearer ${accessToken}` } },
    TIMEOUT_MS,
    'Supabase Auth',
  );
  if (response.status === 401 || response.status === 403) throw unauthorized();
  if (!response.ok) throw upstreamError(`Supabase Auth answered ${response.status}`);
  const user = (await response.json()) as { id?: unknown };
  if (typeof user.id !== 'string') throw unauthorized();
  return { id: user.id };
}

export type RpcAuth = { accessToken: string } | 'service_role';

/** Calls a Postgres function through PostgREST, with the caller's rights or the service role. */
export async function rpc<T>(
  config: SupabaseConfig,
  name: string,
  args: Record<string, unknown>,
  auth: RpcAuth,
): Promise<T> {
  let headers: Record<string, string>;
  if (auth === 'service_role') {
    if (!config.serviceRoleKey) throw new HttpError(500, 'misconfigured', 'Missing service key');
    headers = keyHeaders(config.serviceRoleKey);
  } else {
    headers = { apikey: config.anonKey, Authorization: `Bearer ${auth.accessToken}` };
  }
  const response = await fetchWithTimeout(
    config.fetch,
    `${config.url}/rest/v1/rpc/${name}`,
    {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    },
    TIMEOUT_MS,
    `Postgres ${name}`,
  );
  if (response.status === 401) throw unauthorized();
  if (!response.ok) {
    const body = await response.text();
    console.error(`rpc ${name} failed (${response.status}): ${body.slice(0, 500)}`);
    throw upstreamError(`Postgres ${name} failed (${response.status})`);
  }
  return (await response.json()) as T;
}
