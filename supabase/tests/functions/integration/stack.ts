/**
 * Helpers for the integration tests: they run against the local stack (`supabase start`, which
 * also serves the Edge Functions) and the local Meilisearch. Keys come from `supabase status`
 * and `supabase/functions/.env`; nothing here may point at a hosted project.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SUPABASE_DIR = fileURLToPath(new URL('../../../', import.meta.url));

function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match?.[1]) env[match[1]] = (match[2] ?? '').replace(/^"(.*)"$/, '$1');
  }
  return env;
}

function loadStack() {
  const status = parseEnv(
    execFileSync('supabase', ['status', '-o', 'env'], {
      cwd: SUPABASE_DIR,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }),
  );
  const functionsEnv = parseEnv(readFileSync(`${SUPABASE_DIR}functions/.env`, 'utf8'));
  const apiUrl = status.API_URL;
  if (!apiUrl || !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(apiUrl)) {
    throw new Error('The integration tests only run against the local Supabase stack');
  }
  const required = (value: string | undefined, name: string): string => {
    if (!value)
      throw new Error(`Missing ${name}: run supabase start and copy functions/.env.example`);
    return value;
  };
  return {
    apiUrl,
    anonKey: required(status.ANON_KEY, 'ANON_KEY'),
    serviceRoleKey: required(status.SERVICE_ROLE_KEY, 'SERVICE_ROLE_KEY'),
    meiliUrl: required(functionsEnv.MEILI_PUBLIC_URL, 'MEILI_PUBLIC_URL'),
    meiliBackendKey: required(functionsEnv.MEILI_BACKEND_KEY, 'MEILI_BACKEND_KEY'),
  };
}

export const stack = loadStack();

async function request<T>(url: string, init: RequestInit & { json?: unknown }): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.json !== undefined) headers.set('Content-Type', 'application/json');
  const response = await fetch(url, {
    ...init,
    headers,
    body: init.json === undefined ? init.body : JSON.stringify(init.json),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${init.method ?? 'GET'} ${url} -> ${response.status} ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

export interface TestUser {
  id: string;
  email: string;
  accessToken: string;
}

/** Creates a confirmed user through the admin API and signs it in. */
export async function createUser(displayName: string): Promise<TestUser> {
  const email = `it-${randomUUID()}@example.test`;
  const password = `pw-${randomUUID()}`;
  const admin = { apikey: stack.serviceRoleKey, Authorization: `Bearer ${stack.serviceRoleKey}` };
  const user = await request<{ id: string }>(`${stack.apiUrl}/auth/v1/admin/users`, {
    method: 'POST',
    headers: admin,
    json: { email, password, email_confirm: true, user_metadata: { display_name: displayName } },
  });
  const session = await request<{ access_token: string }>(
    `${stack.apiUrl}/auth/v1/token?grant_type=password`,
    { method: 'POST', headers: { apikey: stack.anonKey }, json: { email, password } },
  );
  return { id: user.id, email, accessToken: session.access_token };
}

export async function deleteUser(user: TestUser): Promise<void> {
  await fetch(`${stack.apiUrl}/auth/v1/admin/users/${user.id}`, {
    method: 'DELETE',
    headers: { apikey: stack.serviceRoleKey, Authorization: `Bearer ${stack.serviceRoleKey}` },
  });
}

const userHeaders = (user: TestUser) => ({
  apikey: stack.anonKey,
  Authorization: `Bearer ${user.accessToken}`,
});

export function rpc<T>(
  user: TestUser,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  return request<T>(`${stack.apiUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: userHeaders(user),
    json: args,
  });
}

export function rest<T>(user: TestUser, method: string, path: string, json?: unknown): Promise<T> {
  return request<T>(`${stack.apiUrl}/rest/v1/${path}`, {
    method,
    headers: { ...userHeaders(user), Prefer: 'return=representation' },
    json,
  });
}

/** Calls an Edge Function as `user`; returns the status and the parsed body. */
export async function callFunction(
  name: string,
  user: TestUser | null,
  body: unknown = {},
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (user) headers.Authorization = `Bearer ${user.accessToken}`;
  const response = await fetch(`${stack.apiUrl}/functions/v1/${name}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

export function meili<T>(
  path: string,
  key: string,
  init: RequestInit & { json?: unknown } = {},
): Promise<T> {
  return request<T>(`${stack.meiliUrl}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${key}` },
  });
}

export async function waitForMeiliTask(taskUid: number): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const task = await meili<{ status: string }>(`/tasks/${taskUid}`, stack.meiliBackendKey);
    if (task.status === 'succeeded') return;
    if (task.status === 'failed' || task.status === 'canceled')
      throw new Error(`Task ${taskUid} ${task.status}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Task ${taskUid} not processed`);
}
