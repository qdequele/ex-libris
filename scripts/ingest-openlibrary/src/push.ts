import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import { BOOKS_PRIMARY_KEY, BookDocSchema, type BookDoc } from '@exlibris/shared';
import type { Meilisearch } from 'meilisearch';
import { fileIdentity } from './build.ts';
import { checkpointKey, pushRange, readPushState, writePushState } from './checkpoint.ts';
import { formatCount, formatDuration } from './format.ts';
import {
  createClient,
  isNotFound,
  isPayloadTooLarge,
  isTransient,
  waitSucceeded,
  type MeiliConfig,
} from './meili.ts';
import type { Paths } from './paths.ts';
import { sqlString } from './sql.ts';

export interface PushOptions {
  index: string;
  limit: number | null;
  /** Only the works with an edition in this language; `--limit` then counts those works. */
  language: string | null;
  batchSize: number;
  /** Batches kept waiting in Meilisearch's queue while it indexes. */
  maxPending: number;
  /** Only these fields (and the key), as a partial update, for the documents where one has a value. */
  fields: string[] | null;
}

/** After the first batch, one document in this many is validated against `BookDocSchema`. */
const VALIDATION_SAMPLE_EVERY = 500;
/**
 * A batch is also cut at this many bytes: Meilisearch Cloud answers 413 to larger requests
 * (seen with 50k documents rich in non-Latin titles).
 */
const MAX_BATCH_BYTES = 20 * 1024 * 1024;

export function validateDocument(row: unknown, fields: readonly string[] | null = null): BookDoc {
  const mask = Object.fromEntries([BOOKS_PRIMARY_KEY, ...(fields ?? [])].map((f) => [f, true]));
  const schema = fields
    ? BookDocSchema.pick(mask as { [K in keyof BookDoc]?: true })
    : BookDocSchema;
  const result = schema.safeParse(row);
  if (!result.success) {
    const id = (row as { key?: unknown }).key;
    throw new Error(
      `Document ${String(id)} does not match BookDocSchema:\n${JSON.stringify(result.error.issues, null, 2)}`,
    );
  }
  return result.data as BookDoc;
}

/**
 * Enqueues documents (NDJSON lines) and returns the tasks created, in order. A partial update
 * keeps the fields a line leaves out. Meilisearch Cloud sometimes answers 413 even below its size
 * limit: the batch is then split in two halves.
 */
async function enqueue(
  client: Meilisearch,
  index: string,
  lines: string[],
  partial: boolean,
): Promise<{ taskUid: number; count: number }[]> {
  for (let attempt = 1; ; attempt++) {
    try {
      const documents = client.index(index);
      const body = lines.join('\n');
      const settings = { primaryKey: BOOKS_PRIMARY_KEY };
      const task = partial
        ? await documents.updateDocumentsFromString(body, 'application/x-ndjson', settings)
        : await documents.addDocumentsFromString(body, 'application/x-ndjson', settings);
      return [{ taskUid: task.taskUid, count: lines.length }];
    } catch (error) {
      if (isPayloadTooLarge(error) && lines.length > 1) {
        console.warn(`  enqueue refused (413) for ${lines.length} documents, splitting the batch`);
        await sleep(10_000);
        const half = Math.ceil(lines.length / 2);
        return [
          ...(await enqueue(client, index, lines.slice(0, half), partial)),
          ...(await enqueue(client, index, lines.slice(half), partial)),
        ];
      }
      if (!isTransient(error) || attempt >= 10) throw error;
      const wait = Math.min(attempt * 10, 60);
      console.warn(`  enqueue failed (${(error as Error).message}), retrying in ${wait}s`);
      await sleep(wait * 1000);
    }
  }
}

/** Interval between two checks of the waiting queue while it is full. */
const QUEUE_POLL_MS = 2000;

/** Additions waiting for an indexing batch on this index, or null on a transient error. */
async function countWaiting(client: Meilisearch, index: string): Promise<number | null> {
  try {
    const { total } = await client.tasks.getTasks({
      statuses: ['enqueued'],
      indexUids: [index],
      limit: 1,
    });
    return total;
  } catch (error) {
    if (isTransient(error)) return null;
    throw error;
  }
}

/** Whether a task is done; a transient error (rate limit, 5xx) counts as not yet. */
async function isFinished(client: Meilisearch, taskUid: number): Promise<boolean> {
  try {
    const { status } = await client.tasks.getTask(taskUid);
    return status !== 'enqueued' && status !== 'processing';
  } catch (error) {
    if (isTransient(error)) return false;
    throw error;
  }
}

/** SQL condition: one of these columns has a value (a non-empty list, a non-null scalar). */
async function hasValueSql(
  connection: DuckDBConnection,
  parquet: string,
  fields: readonly string[],
): Promise<string> {
  const types = new Map(
    (await connection.runAndReadAll(`DESCRIBE SELECT * FROM ${parquet}`))
      .getRowObjectsJS()
      .map((row) => [String(row.column_name), String(row.column_type)]),
  );
  const tests = fields.map((name) => {
    const type = types.get(name);
    if (type === undefined) throw new Error(`Column "${name}" is not in ${parquet}`);
    return type.endsWith('[]') ? `len("${name}") > 0` : `"${name}" IS NOT NULL`;
  });
  return `(${tests.join(' OR ')})`;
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
    options.fields,
  );
  const state = readPushState(paths.pushState);
  const instance = await DuckDBInstance.create(':memory:');
  const connection = await instance.connect();
  try {
    const parquet = `read_parquet(${sqlString(paths.parquet)})`;
    const conditions = [
      ...(options.language ? [`list_contains(languages, ${sqlString(options.language)})`] : []),
      ...(options.fields ? [await hasValueSql(connection, parquet, options.fields)] : []),
    ];
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const columns = options.fields
      ? [BOOKS_PRIMARY_KEY, ...options.fields].map((name) => `"${name}"`).join(', ')
      : '*';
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
      `Pushing to ${config.url}, index "${options.index}"${options.language ? `, language ${options.language}` : ''}${options.fields ? `, fields ${options.fields.join(', ')} (partial update)` : ''}: documents ${formatCount(start)}..${formatCount(end)} of ${formatCount(total)}`,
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
      for (const task of await enqueue(client, options.index, batch, options.fields !== null)) {
        offset += task.count;
        pending.push({ taskUid: task.taskUid, end: offset });
      }
      batch = [];
      batchBytes = 0;
      firstBatch = false;
      // Meilisearch merges every waiting addition into its next indexing batch. Capping the
      // batches still waiting (not the unconfirmed ones) keeps a full queue ready when a batch
      // ends; capping the unconfirmed ones would leave the queue empty and the next batch tiny.
      for (;;) {
        // Record the batches Meilisearch has already finished, so the checkpoint and the
        // progress line follow the indexing.
        while (pending[0] && (await isFinished(client, pending[0].taskUid))) await confirmOldest();
        if (pending.length >= 4 * options.maxPending) {
          await confirmOldest();
          continue;
        }
        const waiting = await countWaiting(client, options.index);
        if (waiting !== null && waiting < options.maxPending) break;
        await sleep(QUEUE_POLL_MS);
      }
    };

    // The parquet file is sorted by editions_count DESC, id: OFFSET/LIMIT select the same
    // documents on every run (insertion order is preserved by default, a filter keeps it).
    const result = await connection.stream(
      `SELECT ${columns} FROM ${parquet} ${where} LIMIT ${end - start} OFFSET ${start}`,
    );
    let seen = 0;
    for await (const rows of result.yieldRowObjectJs()) {
      for (const row of rows) {
        if (firstBatch || seen % VALIDATION_SAMPLE_EVERY === 0)
          validateDocument(row, options.fields);
        seen++;
        const json = JSON.stringify(row);
        batch.push(json);
        // Bytes, not UTF-16 units: titles in Cyrillic or CJK take 2 to 3 bytes per character.
        batchBytes += Buffer.byteLength(json) + 1;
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
