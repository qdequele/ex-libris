/**
 * Every Meilisearch index of the app starts with this prefix: the remote instance is shared
 * with other projects, and the keys below are limited to `exlibris_*`.
 */
export const INDEX_PREFIX = 'exlibris_';
export const INDEX_PATTERN = `${INDEX_PREFIX}*`;

/**
 * API keys created by `pnpm ingest setup`. A key's value is derived from the master key and its
 * uid, so fixed uids give the same values on every run against the same instance. The values
 * are secrets of the Edge Functions and never reach the app.
 */
export const MEILI_KEYS = {
  /** Used by the Edge Functions to write documents and wait for tasks (`MEILI_BACKEND_KEY`). */
  backend: {
    uid: '5630c087-f3f5-4f21-8021-66450851cf95',
    name: 'exlibris-backend',
    description: 'Edge Functions: documents, indexes, settings and tasks of the exlibris_* indexes',
    actions: ['documents.*', 'indexes.*', 'settings.*', 'tasks.*'],
    indexes: [INDEX_PATTERN],
    expiresAt: null,
  },
  /** Signs the tenant tokens handed to the app (`MEILI_TENANT_PARENT_KEY`). */
  tenantParent: {
    uid: '071adec3-0fb0-416a-b777-2b5d642a6b1f',
    name: 'exlibris-tenant-parent',
    description: 'Search-only parent key of the tenant tokens issued by the search-token function',
    actions: ['search'],
    indexes: [INDEX_PATTERN],
    expiresAt: null,
  },
} as const;

/**
 * The Phase 0 static search key embedded in the app. Replaced by tenant tokens in Phase 1:
 * `pnpm ingest setup` deletes it.
 */
export const LEGACY_APP_SEARCH_KEY_UID = 'bcde9406-e2cd-46a2-8689-e99c0a37739a';
