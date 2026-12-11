/**
 * Meilisearch tenant tokens: a JWT (HS256) signed with the value of a parent API key, whose
 * payload carries `searchRules`, `apiKeyUid` (the parent key's uid) and `exp`. Meilisearch checks
 * the signature with the key identified by `apiKeyUid`, so the parent key never leaves the
 * backend. See https://www.meilisearch.com/docs/learn/security/generate_tenant_token_scratch
 */

export type SearchRules = Record<string, { filter?: string } | null>;

export interface TenantTokenOptions {
  /** Value of the parent key (search action on the indexes of the rules). */
  apiKey: string;
  apiKeyUid: string;
  searchRules: SearchRules;
  expiresAt: Date;
}

export interface TenantTokenPayload {
  searchRules: SearchRules;
  apiKeyUid: string;
  exp: number;
}

const encoder = new TextEncoder();

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlJson(value: unknown): string {
  return base64Url(encoder.encode(JSON.stringify(value)));
}

export async function createTenantToken(options: TenantTokenOptions): Promise<string> {
  const payload: TenantTokenPayload = {
    searchRules: options.searchRules,
    apiKeyUid: options.apiKeyUid,
    exp: Math.floor(options.expiresAt.getTime() / 1000),
  };
  const unsigned = `${base64UrlJson({ alg: 'HS256', typ: 'JWT' })}.${base64UrlJson(payload)}`;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(options.apiKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(unsigned));
  return `${unsigned}.${base64Url(new Uint8Array(signature))}`;
}
