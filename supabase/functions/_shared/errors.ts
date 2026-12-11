import type { FunctionError, FunctionErrorCode } from '@exlibris/shared';

/** An error whose code and message are safe to return to the client. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: FunctionErrorCode;

  constructor(status: number, code: FunctionErrorCode, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

export const unauthorized = (message = 'Missing or invalid access token') =>
  new HttpError(401, 'unauthorized', message);
export const invalidRequest = (message: string) => new HttpError(400, 'invalid_request', message);
export const upstreamError = (message: string) => new HttpError(502, 'upstream_error', message);

export function errorBody(error: HttpError): FunctionError {
  return { error: { code: error.code, message: error.message } };
}

/**
 * Maps any thrown value to an HttpError. Unexpected errors are logged (message only: requests
 * and environment values are never logged) and returned as a generic 500.
 */
export function toHttpError(error: unknown, context: string): HttpError {
  if (error instanceof HttpError) {
    if (error.status >= 500) console.error(`[${context}] ${error.code}: ${error.message}`);
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[${context}] internal: ${message}`);
  return new HttpError(500, 'internal', 'Internal error');
}
