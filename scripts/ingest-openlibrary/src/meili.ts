import { Meilisearch, MeilisearchApiError, type Task } from 'meilisearch';

export interface MeiliConfig {
  url: string;
  apiKey: string;
}

export function meiliConfigFromEnv(env: NodeJS.ProcessEnv = process.env): MeiliConfig {
  const url = env.MEILI_URL;
  const apiKey = env.MEILI_ADMIN_KEY;
  if (!url || !apiKey)
    throw new Error('MEILI_URL and MEILI_ADMIN_KEY must be set (see the repository .env)');
  return { url: url.replace(/\/+$/, ''), apiKey };
}

export function createClient(config: MeiliConfig): Meilisearch {
  return new Meilisearch({ host: config.url, apiKey: config.apiKey });
}

export function isNotFound(error: unknown): boolean {
  return error instanceof MeilisearchApiError && error.response.status === 404;
}

/** Waits for a task without a timeout and throws with Meilisearch's own error unless it succeeded. */
export async function waitSucceeded(
  client: Meilisearch,
  taskUid: number,
  what: string,
): Promise<Task> {
  const task = await client.tasks.waitForTask(taskUid, { timeout: 0, interval: 250 });
  if (task.status !== 'succeeded') {
    const reason = task.error ? `${task.error.code}: ${task.error.message}` : 'no error message';
    throw new Error(`${what}: task ${task.uid} ended "${task.status}" (${reason})`);
  }
  return task;
}
