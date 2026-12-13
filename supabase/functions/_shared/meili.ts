import { BOOKS_INDEX, BOOKS_PRIMARY_KEY } from '@exlibris/shared';
import { fetchWithTimeout } from './http.ts';
import { upstreamError } from './errors.ts';

export interface MeiliTask {
  taskUid: number;
}

/** The catalogue is keyed by edition (`BOOKS_PRIMARY_KEY`); the other indexes by `id`. */
function primaryKeyOf(index: string): string {
  return index === BOOKS_INDEX ? BOOKS_PRIMARY_KEY : 'id';
}

export interface MeiliSearchQuery {
  indexUid: string;
  q: string;
  limit?: number;
  showRankingScore?: boolean;
  attributesToRetrieve?: readonly string[];
  filter?: string;
  /** Keeps one hit per value of this attribute (`BOOKS_DISTINCT`: one edition per work). */
  distinct?: string;
}

export interface MeiliSearchResult<T> {
  indexUid: string;
  hits: (T & { _rankingScore?: number })[];
}

interface TaskStatus {
  uid: number;
  status: 'enqueued' | 'processing' | 'succeeded' | 'failed' | 'canceled';
  error?: { code?: string; message?: string } | null;
}

export interface MeiliClientOptions {
  /** Meilisearch URL as seen from the function (`http://host.docker.internal:7711` locally). */
  url: string;
  /** Backend key: documents, indexes, settings and tasks of `exlibris_*`. Never the master key. */
  apiKey: string;
  fetch: typeof fetch;
  timeoutMs?: number;
}

/** Minimal Meilisearch client over `fetch` (no SDK: smaller bundle, trivially mockable). */
export class MeiliClient {
  readonly #url: string;
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(options: MeiliClientOptions) {
    this.#url = options.url.replace(/\/+$/, '');
    this.#apiKey = options.apiKey;
    this.#fetch = options.fetch;
    this.#timeoutMs = options.timeoutMs ?? 10_000;
  }

  async #request<T>(method: string, path: string, body?: unknown): Promise<T | null> {
    const response = await fetchWithTimeout(
      this.#fetch,
      `${this.#url}${path}`,
      {
        method,
        headers: {
          Authorization: `Bearer ${this.#apiKey}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      this.#timeoutMs,
      'Meilisearch',
    );
    if (response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { code?: string };
      throw upstreamError(
        `Meilisearch ${method} ${path.split('?')[0]}: ${response.status} ${error.code ?? ''}`.trim(),
      );
    }
    return (await response.json()) as T;
  }

  async #enqueue(method: string, path: string, body: unknown): Promise<number> {
    const task = await this.#request<MeiliTask>(method, path, body);
    if (!task) throw upstreamError(`Meilisearch ${method} ${path.split('?')[0]}: index not found`);
    return task.taskUid;
  }

  /** Documents matching a filter (`POST /indexes/{uid}/documents/fetch`, `documents.get`). */
  async fetchDocuments<T>(
    index: string,
    query: { filter: string; limit: number; fields?: readonly string[] },
  ): Promise<T[]> {
    const result = await this.#request<{ results: T[] }>(
      'POST',
      `/indexes/${encodeURIComponent(index)}/documents/fetch`,
      { filter: query.filter, limit: query.limit, fields: query.fields },
    );
    return result?.results ?? [];
  }

  /**
   * Several searches in one request (`POST /multi-search`, `search` action). Results come back
   * in the order of the queries.
   */
  async multiSearch<T>(queries: readonly MeiliSearchQuery[]): Promise<MeiliSearchResult<T>[]> {
    if (queries.length === 0) return [];
    const result = await this.#request<{ results: MeiliSearchResult<T>[] }>(
      'POST',
      '/multi-search',
      { queries },
    );
    if (!result) throw upstreamError('Meilisearch multi-search: index not found');
    return result.results;
  }

  async getDocument<T>(index: string, id: string): Promise<T | null> {
    return this.#request<T>(
      'GET',
      `/indexes/${encodeURIComponent(index)}/documents/${encodeURIComponent(id)}`,
    );
  }

  /** Adds or replaces whole documents. Returns the task uid. */
  addDocuments(
    index: string,
    documents: readonly unknown[],
    primaryKey = primaryKeyOf(index),
  ): Promise<number> {
    return this.#enqueue(
      'POST',
      `/indexes/${encodeURIComponent(index)}/documents?primaryKey=${primaryKey}`,
      documents,
    );
  }

  /** Adds documents or updates the given fields of existing ones. Returns the task uid. */
  updateDocuments(
    index: string,
    documents: readonly unknown[],
    primaryKey = primaryKeyOf(index),
  ): Promise<number> {
    return this.#enqueue(
      'PUT',
      `/indexes/${encodeURIComponent(index)}/documents?primaryKey=${primaryKey}`,
      documents,
    );
  }

  /** Deletes the documents matching a filter (`POST /indexes/{uid}/documents/delete`). */
  deleteDocumentsByFilter(index: string, filter: string): Promise<number> {
    return this.#enqueue('POST', `/indexes/${encodeURIComponent(index)}/documents/delete`, {
      filter,
    });
  }

  deleteDocuments(index: string, ids: readonly string[]): Promise<number> {
    return this.#enqueue(
      'POST',
      `/indexes/${encodeURIComponent(index)}/documents/delete-batch`,
      ids,
    );
  }

  /** Waits until every task succeeded; fails on the first failed task or after `timeoutMs`. */
  async waitForTasks(
    taskUids: readonly number[],
    timeoutMs: number,
    sleep: (ms: number) => Promise<void> = defaultSleep,
  ): Promise<void> {
    const remaining = new Set(taskUids);
    const deadline = Date.now() + timeoutMs;
    let interval = 50;
    while (remaining.size > 0) {
      for (const uid of [...remaining]) {
        const task = await this.#request<TaskStatus>('GET', `/tasks/${uid}`);
        if (!task) throw upstreamError(`Meilisearch task ${uid} not found`);
        if (task.status === 'succeeded') remaining.delete(uid);
        else if (task.status === 'failed' || task.status === 'canceled') {
          throw upstreamError(
            `Meilisearch task ${uid} ${task.status}: ${task.error?.code ?? 'unknown error'}`,
          );
        }
      }
      if (remaining.size === 0) return;
      if (Date.now() >= deadline) {
        throw upstreamError(`Meilisearch tasks not processed after ${timeoutMs} ms`);
      }
      await sleep(interval);
      interval = Math.min(interval * 2, 500);
    }
  }
}

export function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
