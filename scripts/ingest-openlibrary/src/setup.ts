import {
  BOOKS_PRIMARY_KEY,
  LEGACY_APP_SEARCH_KEY_UID,
  LIBRARY_INDEX,
  MEILI_KEYS,
} from '@exlibris/shared';
import type { Key, Meilisearch, Settings } from 'meilisearch';
import { createClient, isNotFound, waitSucceeded, type MeiliConfig } from './meili.ts';
import {
  BOOKS_SETTINGS,
  LIBRARY_SETTINGS_FOR_SETUP,
  settingsDiff,
  withPopularityRule,
} from './settings.ts';

async function ensureIndex(client: Meilisearch, uid: string, primaryKey: string): Promise<void> {
  try {
    const index = await client.getIndex(uid);
    if (index.primaryKey && index.primaryKey !== primaryKey) {
      throw new Error(
        `Index "${uid}" exists with primary key "${index.primaryKey}", expected "${primaryKey}"`,
      );
    }
    console.log(`• index "${uid}": exists`);
  } catch (error) {
    if (!isNotFound(error)) throw error;
    const task = await client.createIndex(uid, { primaryKey });
    await waitSucceeded(client, task.taskUid, `Creating index "${uid}"`);
    console.log(`• index "${uid}": created`);
  }
}

async function applySettings(
  client: Meilisearch,
  uid: string,
  desiredFor: (current: Settings) => Settings,
): Promise<void> {
  const index = client.index(uid);
  const current = await index.getSettings();
  const desired = desiredFor(current);
  const diff = settingsDiff(current, desired);
  const changed = Object.keys(diff);
  if (changed.length === 0) {
    console.log(`• settings of "${uid}": up to date`);
    return;
  }
  console.log(
    `• settings of "${uid}": updating ${changed.join(', ')} (may re-index existing documents)…`,
  );
  const task = await index.updateSettings(diff);
  await waitSucceeded(client, task.taskUid, `Updating the settings of "${uid}"`);
  console.log(`• settings of "${uid}": applied`);
}

type KeySpec = (typeof MEILI_KEYS)[keyof typeof MEILI_KEYS];

/** Creates the key with its fixed uid, or checks the existing one (actions and indexes are immutable). */
async function ensureKey(client: Meilisearch, spec: KeySpec): Promise<Key> {
  try {
    const key = await client.getKey(spec.uid);
    const matches =
      [...key.actions].sort().join() === [...spec.actions].sort().join() &&
      [...key.indexes].sort().join() === [...spec.indexes].sort().join() &&
      key.expiresAt === null;
    console.log(
      `• key "${key.name}": exists${matches ? '' : ' (WARNING: actions/indexes/expiry differ from the expected ones; delete it and re-run setup)'}`,
    );
    return key;
  } catch (error) {
    if (!isNotFound(error)) throw error;
    const key = await client.createKey({
      uid: spec.uid,
      name: spec.name,
      description: spec.description,
      actions: [...spec.actions],
      indexes: [...spec.indexes],
      expiresAt: null,
    });
    console.log(`• key "${key.name}": created`);
    return key;
  }
}

/** The Phase 0 static search key embedded in the app is replaced by tenant tokens. */
async function deleteLegacySearchKey(client: Meilisearch): Promise<void> {
  try {
    await client.deleteKey(LEGACY_APP_SEARCH_KEY_UID);
    console.log(
      '• legacy app search key: deleted (the app now searches with tenant tokens from the search-token function)',
    );
  } catch (error) {
    if (!isNotFound(error)) throw error;
    console.log('• legacy app search key: absent');
  }
}

/**
 * Creates the catalogue index (`booksIndex`) and the library index with their settings, the
 * backend key of the Edge Functions and the parent key of the tenant tokens. Prints the key
 * values and where they go; never prints the master key.
 */
export async function setup(config: MeiliConfig, booksIndex: string): Promise<void> {
  const client = createClient(config);
  await ensureIndex(client, booksIndex, BOOKS_PRIMARY_KEY);
  await applySettings(client, booksIndex, (current) => ({
    ...BOOKS_SETTINGS,
    rankingRules: withPopularityRule(current.rankingRules ?? []),
  }));
  await ensureIndex(client, LIBRARY_INDEX, 'id');
  await applySettings(client, LIBRARY_INDEX, () => LIBRARY_SETTINGS_FOR_SETUP);

  const backend = await ensureKey(client, MEILI_KEYS.backend);
  const tenantParent = await ensureKey(client, MEILI_KEYS.tenantParent);
  await deleteLegacySearchKey(client);

  console.log(`\nMeilisearch URL: ${config.url}`);
  console.log(
    'Edge Functions secrets (supabase/functions/.env locally, `supabase secrets set` remotely):',
  );
  console.log(`  MEILI_BACKEND_KEY=${backend.key}`);
  console.log(`  MEILI_TENANT_PARENT_KEY=${tenantParent.key}`);
  console.log(
    'The app holds no Meilisearch key: it gets a tenant token from the search-token function.',
  );
}
