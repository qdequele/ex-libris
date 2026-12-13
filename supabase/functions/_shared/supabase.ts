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

function authHeaders(config: SupabaseConfig, auth: RpcAuth): Record<string, string> {
  if (auth === 'service_role') {
    if (!config.serviceRoleKey) throw new HttpError(500, 'misconfigured', 'Missing service key');
    return keyHeaders(config.serviceRoleKey);
  }
  return { apikey: config.anonKey, Authorization: `Bearer ${auth.accessToken}` };
}

/** GET on PostgREST (`/rest/v1/{path}`, e.g. `scan_photos?id=eq.…&select=id`). RLS applies. */
export async function restSelect<T>(
  config: SupabaseConfig,
  path: string,
  auth: RpcAuth,
): Promise<T[]> {
  const response = await fetchWithTimeout(
    config.fetch,
    `${config.url}/rest/v1/${path}`,
    { headers: authHeaders(config, auth) },
    TIMEOUT_MS,
    'Postgres select',
  );
  if (response.status === 401) throw unauthorized();
  if (!response.ok) {
    console.error(
      `select ${path.split('?')[0]} failed (${response.status}): ${(await response.text()).slice(0, 300)}`,
    );
    throw upstreamError(`Postgres select failed (${response.status})`);
  }
  return (await response.json()) as T[];
}

const STORAGE_TIMEOUT_MS = 20_000;

function objectUrl(config: SupabaseConfig, bucket: string, path: string): string {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  return `${config.url}/storage/v1/object/${encodeURIComponent(bucket)}/${encoded}`;
}

/** Downloads a Storage object. Returns null when it does not exist or is not readable. */
export async function downloadObject(
  config: SupabaseConfig,
  bucket: string,
  path: string,
  auth: RpcAuth,
): Promise<Uint8Array | null> {
  const response = await fetchWithTimeout(
    config.fetch,
    objectUrl(config, bucket, path),
    { headers: authHeaders(config, auth) },
    STORAGE_TIMEOUT_MS,
    'Storage',
  );
  // Storage answers 400 or 404 for a missing (or invisible under RLS) object.
  if (response.status === 404 || response.status === 400 || response.status === 403) {
    await response.body?.cancel();
    return null;
  }
  if (response.status === 401) throw unauthorized();
  if (!response.ok) {
    await response.body?.cancel();
    throw upstreamError(`Storage download failed (${response.status})`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/** Deletes a Storage object; true when it was deleted. */
export async function deleteObject(
  config: SupabaseConfig,
  bucket: string,
  path: string,
  auth: RpcAuth,
): Promise<boolean> {
  const response = await fetchWithTimeout(
    config.fetch,
    objectUrl(config, bucket, path),
    { method: 'DELETE', headers: authHeaders(config, auth) },
    STORAGE_TIMEOUT_MS,
    'Storage',
  );
  await response.body?.cancel();
  return response.ok;
}

/** Uploads (or replaces) a Storage object. Returns whether Storage accepted it. */
export async function uploadObject(
  config: SupabaseConfig,
  bucket: string,
  path: string,
  bytes: Uint8Array<ArrayBuffer>,
  contentType: string,
  auth: RpcAuth,
): Promise<boolean> {
  const response = await fetchWithTimeout(
    config.fetch,
    objectUrl(config, bucket, path),
    {
      method: 'POST',
      headers: { ...authHeaders(config, auth), 'Content-Type': contentType, 'x-upsert': 'true' },
      body: bytes,
    },
    STORAGE_TIMEOUT_MS,
    'Storage',
  );
  if (!response.ok) {
    console.error(
      `upload ${bucket}/${path} failed (${response.status}): ${(await response.text()).slice(0, 300)}`,
    );
    return false;
  }
  await response.body?.cancel();
  return true;
}
