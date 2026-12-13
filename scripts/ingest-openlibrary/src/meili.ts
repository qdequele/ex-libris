import { setTimeout as sleep } from 'node:timers/promises';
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

/** True for a 413 answer (request entity too large). */
export function isPayloadTooLarge(error: unknown): boolean {
  return error instanceof MeilisearchApiError && error.response.status === 413;
}

/**
 * True for errors worth retrying: a 429 from Meilisearch Cloud's rate limit, a 5xx, or a network
 * failure (no HTTP response).
 */
export function isTransient(error: unknown): boolean {
  if (error instanceof MeilisearchApiError) {
    const status = error.response.status;
    return status === 429 || status >= 500;
  }
  return true;
}

/** Interval between two task polls; Meilisearch Cloud rate-limits faster polling. */
const TASK_POLL_MS = 2000;
/** Pause after a transient polling error before asking again. */
const TASK_RETRY_MS = 10_000;

/**
 * Waits for a task without a timeout and throws with Meilisearch's own error unless it succeeded.
 * Transient polling errors (rate limit, 5xx, network) are retried.
 */
export async function waitSucceeded(
  client: Meilisearch,
  taskUid: number,
  what: string,
): Promise<Task> {
  for (;;) {
    let task: Task;
    try {
      task = await client.tasks.getTask(taskUid);
    } catch (error) {
      if (!isTransient(error)) throw error;
      await sleep(TASK_RETRY_MS);
      continue;
    }
    if (task.status === 'enqueued' || task.status === 'processing') {
      await sleep(TASK_POLL_MS);
      continue;
    }
    if (task.status !== 'succeeded') {
      const reason = task.error ? `${task.error.code}: ${task.error.message}` : 'no error message';
      throw new Error(`${what}: task ${task.uid} ended "${task.status}" (${reason})`);
    }
    return task;
  }
}
