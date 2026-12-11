import type { z } from 'zod';
import { errorBody, HttpError, invalidRequest, toHttpError } from './errors.ts';

/** The app is native (no browser origin to protect), but CORS keeps the functions usable from web tools. */
export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
} as const;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

export type Handler = (request: Request) => Promise<Response>;

/** POST-only handler with CORS preflight and uniform `{ error: { code, message } }` errors. */
export function serveFunction(name: string, handler: Handler): Handler {
  return async (request) => {
    if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
    try {
      if (request.method !== 'POST') {
        throw new HttpError(405, 'method_not_allowed', 'Use POST');
      }
      return await handler(request);
    } catch (error) {
      const httpError = toHttpError(error, name);
      return json(errorBody(httpError), httpError.status);
    }
  };
}

/** Parses the JSON body (an empty body is `{}`) against a zod schema. */
export async function readBody<T extends z.ZodType>(
  request: Request,
  schema: T,
): Promise<z.infer<T>> {
  const text = await request.text();
  let value: unknown = {};
  if (text.trim() !== '') {
    try {
      value = JSON.parse(text);
    } catch {
      throw invalidRequest('Body is not valid JSON');
    }
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? ` at ${issue.path.join('.')}` : '';
    throw invalidRequest(`Invalid request${where}: ${issue?.message ?? 'unknown error'}`);
  }
  return parsed.data;
}

/** `fetch` with a timeout. Network errors and timeouts become `upstream_error`. */
export async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  what: string,
): Promise<Response> {
  try {
    return await fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    const reason =
      error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
        ? `timed out after ${timeoutMs} ms`
        : 'network error';
    throw new HttpError(502, 'upstream_error', `${what}: ${reason}`);
  }
}
