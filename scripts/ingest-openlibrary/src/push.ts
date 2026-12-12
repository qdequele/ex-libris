import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { DuckDBInstance } from '@duckdb/node-api';
import { BOOKS_PRIMARY_KEY, BookDocSchema, type BookDoc } from '@exlibris/shared';
import { MeilisearchApiError, type Meilisearch } from 'meilisearch';
import { fileIdentity } from './build.ts';
import { checkpointKey, pushRange, readPushState, writePushState } from './checkpoint.ts';
import { formatCount, formatDuration } from './format.ts';
import { createClient, isNotFound, waitSucceeded, type MeiliConfig } from './meili.ts';
import type { Paths } from './paths.ts';
import { sqlString } from './sql.ts';

export interface PushOptions {
  index: string;
  limit: number | null;
  /** Only the works with an edition in this language; `--limit` then counts those works. */
  language: string | null;
  batchSize: number;
}

/**
 * Enqueued batches not yet confirmed. Meilisearch accepts documents while it indexes and merges
 * consecutive additions into one indexing batch, so a wide window indexes faster than waiting
 * for each task. It is still bounded: every enqueued payload sits on the instance's disk until
 * it is processed (at most this many batches of `MAX_BATCH_BYTES`).
 */
const MAX_PENDING_TASKS = 16;
/** After the first batch, one document in this many is validated against `BookDocSchema`. */
const VALIDATION_SAMPLE_EVERY = 500;
/**
 * A batch is also cut at this many bytes: the most-edited works come first and carry up
 * to 3000 ISBNs each, which would exceed Meilisearch's 100 MB payload limit at 10k documents.
 */
const MAX_BATCH_BYTES = 30 * 1024 * 1024;

export function validateDocument(row: unknown): BookDoc {
  const result = BookDocSchema.safeParse(row);
  if (!result.success) {
    const id = (row as { key?: unknown }).key;
    throw new Error(
      `Document ${String(id)} does not match BookDocSchema:\n${JSON.stringify(result.error.issues, null, 2)}`,
    );
  }
  return result.data;
}

async function enqueue(client: Meilisearch, index: string, ndjson: string): Promise<number> {
  for (let attempt = 1; ; attempt++) {
    try {
      const task = await client
        .index(index)
        .addDocumentsFromString(ndjson, 'application/x-ndjson', { primaryKey: BOOKS_PRIMARY_KEY });
      return task.taskUid;
    } catch (error) {
      const clientError = error instanceof MeilisearchApiError && error.response.status < 500;
      if (clientError || attempt >= 5) throw error;
      console.warn(`  enqueue failed (${(error as Error).message}), retrying in ${attempt * 5}s`);
      await sleep(attempt * 5000);
    }
  }
}

async function isFinished(client: Meilisearch, taskUid: number): Promise<boolean> {
  const { status } = await client.tasks.getTask(taskUid);
  return status !== 'enqueued' && status !== 'processing';
}

export async function push(config: MeiliConfig, paths: Paths, options: PushOptions): Promise<void> {
  if (!existsSync(paths.parquet))
    throw new Error(`${paths.parquet} not found: run \`pnpm ingest build\` first`);
  const client = createClient(config);
  try {
    await client.getIndex(options.index);
  } catch (error) {
    if (isNotFound(error))
      throw new Error(
        `Index "${options.index}" not found: run \`pnpm ingest setup --index ${options.index}\` first`,
      );
    throw error;
  }

  const key = checkpointKey(
    config.url,
    options.index,
    fileIdentity(paths.parquet),
    options.language,
  );
  const state = readPushState(paths.pushState);
  const instance = await DuckDBInstance.create(':memory:');
  const connection = await instance.connect();
  try {
    const parquet = `read_parquet(${sqlString(paths.parquet)})`;
    const where = options.language
      ? `WHERE list_contains(languages, ${sqlString(options.language)})`
      : '';
    const total = Number(
      (
        await connection.runAndReadAll(`SELECT count(*) FROM ${parquet} ${where}`)
      ).getRowsJS()[0]?.[0],
    );
    const { start, end } = pushRange({
      pushed: state[key]?.pushed ?? 0,
      total,
      limit: options.limit,
    });
    console.log(
      `Pushing to ${config.url}, index "${options.index}"${options.language ? `, language ${options.language}` : ''}: documents ${formatCount(start)}..${formatCount(end)} of ${formatCount(total)}`,
    );
    if (start >= end) {
      console.log('Nothing to push: every requested document is already confirmed.');
      return;
    }
    if (start > 0)
      console.log(`Resuming after ${formatCount(start)} confirmed documents (${paths.pushState})`);

    const started = Date.now();
    const pending: { taskUid: number; end: number }[] = [];
    let offset = start;
    let batch: string[] = [];
    let batchBytes = 0;
    let firstBatch = true;

    const confirmOldest = async () => {
      const task = pending.shift();
      if (!task) return;
      await waitSucceeded(client, task.taskUid, `Adding documents to "${options.index}"`);
      state[key] = { pushed: task.end, total, updatedAt: new Date().toISOString() };
      writePushState(paths.pushState, state);
      const done = task.end - start;
      const seconds = (Date.now() - started) / 1000;
      const rate = done / seconds;
      console.log(
        `  ${formatCount(task.end)} / ${formatCount(end)} (${((100 * task.end) / end).toFixed(1)}%)` +
          ` — ${formatCount(Math.round(rate))} docs/s — ETA ${formatDuration((end - task.end) / rate)}`,
      );
    };

    const send = async () => {
      if (batch.length === 0) return;
      const taskUid = await enqueue(client, options.index, batch.join('\n'));
      offset += batch.length;
      pending.push({ taskUid, end: offset });
      batch = [];
      batchBytes = 0;
      firstBatch = false;
      while (pending.length >= MAX_PENDING_TASKS) await confirmOldest();
      // Without blocking: record the batches Meilisearch has already finished, so the
      // checkpoint and the progress line follow the indexing instead of the window.
      while (pending[0] && (await isFinished(client, pending[0].taskUid))) await confirmOldest();
    };

    // The parquet file is sorted by editions_count DESC, id: OFFSET/LIMIT select the same
    // documents on every run (insertion order is preserved by default, a filter keeps it).
    const result = await connection.stream(
      `SELECT * FROM ${parquet} ${where} LIMIT ${end - start} OFFSET ${start}`,
    );
    let seen = 0;
    for await (const rows of result.yieldRowObjectJs()) {
      for (const row of rows) {
        if (firstBatch || seen % VALIDATION_SAMPLE_EVERY === 0) validateDocument(row);
        seen++;
        const json = JSON.stringify(row);
        batch.push(json);
        batchBytes += json.length + 1;
        if (batch.length >= options.batchSize || batchBytes >= MAX_BATCH_BYTES) await send();
      }
    }
    await send();
    while (pending.length > 0) await confirmOldest();
    console.log(
      `Done: ${formatCount(end - start)} documents in ${formatDuration((Date.now() - started) / 1000)}`,
    );
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
}
