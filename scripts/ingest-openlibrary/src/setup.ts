import type { Key, Meilisearch } from 'meilisearch';
import { createClient, isNotFound, waitSucceeded, type MeiliConfig } from './meili.ts';
import { BOOKS_SETTINGS, SEARCH_KEY, settingsDiff, withPopularityRule } from './settings.ts';

async function ensureIndex(client: Meilisearch, uid: string): Promise<void> {
  try {
    const index = await client.getIndex(uid);
    if (index.primaryKey && index.primaryKey !== 'id') {
      throw new Error(
        `Index "${uid}" exists with primary key "${index.primaryKey}", expected "id"`,
      );
    }
    console.log(`• index "${uid}": exists`);
  } catch (error) {
    if (!isNotFound(error)) throw error;
    const task = await client.createIndex(uid, { primaryKey: 'id' });
    await waitSucceeded(client, task.taskUid, `Creating index "${uid}"`);
    console.log(`• index "${uid}": created`);
  }
}

async function applySettings(client: Meilisearch, uid: string): Promise<void> {
  const index = client.index(uid);
  const current = await index.getSettings();
  const desired = {
    ...BOOKS_SETTINGS,
    rankingRules: withPopularityRule(current.rankingRules ?? []),
  };
  const diff = settingsDiff(current, desired);
  const changed = Object.keys(diff);
  if (changed.length === 0) {
    console.log(`• settings: up to date`);
    return;
  }
  console.log(`• settings: updating ${changed.join(', ')} (may re-index existing documents)…`);
  const task = await index.updateSettings(diff);
  await waitSucceeded(client, task.taskUid, `Updating the settings of "${uid}"`);
  console.log(`• settings: applied (ranking rules: ${desired.rankingRules.join(', ')})`);
}

async function ensureSearchKey(client: Meilisearch): Promise<Key> {
  try {
    const key = await client.getKey(SEARCH_KEY.uid);
    const matches =
      key.actions.join() === SEARCH_KEY.actions.join() &&
      key.indexes.join() === SEARCH_KEY.indexes.join() &&
      key.expiresAt === null;
    console.log(
      `• search key "${key.name}": exists${matches ? '' : ' (WARNING: actions/indexes/expiry differ from the expected ones)'}`,
    );
    return key;
  } catch (error) {
    if (!isNotFound(error)) throw error;
    const key = await client.createKey({
      ...SEARCH_KEY,
      actions: [...SEARCH_KEY.actions],
      indexes: [...SEARCH_KEY.indexes],
    });
    console.log(`• search key "${key.name}": created`);
    return key;
  }
}

export async function setup(config: MeiliConfig, indexUid: string): Promise<void> {
  const client = createClient(config);
  await ensureIndex(client, indexUid);
  await applySettings(client, indexUid);
  const key = await ensureSearchKey(client);
  console.log(`\nMeilisearch URL: ${config.url}`);
  console.log(`Search key (${SEARCH_KEY.indexes.join(', ')}): ${key.key}`);
}
