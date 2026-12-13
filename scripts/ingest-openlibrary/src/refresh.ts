import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BOOK_KEY_REGEX, BookDocSchema, WORK_ID_REGEX } from '@exlibris/shared';
import { bnfAuthors } from './bnf/authors.ts';
import { bnfBuild } from './bnf/build.ts';
import { bnfDownload } from './bnf/download.ts';
import { build, fileIdentity } from './build.ts';
import { download } from './download.ts';
import { openDuckDb, queryValue } from './duckdb.ts';
import { formatCount, formatDuration } from './format.ts';
import { createClient, waitSucceeded, type MeiliConfig } from './meili.ts';
import type { Paths } from './paths.ts';
import { push } from './push.ts';
import { sqlString } from './sql.ts';

/**
 * `pnpm ingest refresh`: brings an index up to date with the latest dumps in one command.
 *
 * The reference of an index (`data/build/refresh-<target>.parquet`) holds the key and a hash of
 * every document it was last sent. A refresh downloads and rebuilds the sources, compares the new
 * documents with the reference, sends only the new and changed ones, deletes the keys that are
 * gone, and only then replaces the reference. Interrupted, it resumes where it stopped.
 */

export interface RefreshOptions {
  index: string;
  /** Keep the dumps on disk: rebuild and send what they give. */
  skipDownload: boolean;
  /** Plan and report, send nothing. */
  dryRun: boolean;
  /** Record the current files as what the index holds, send nothing. */
  baseline: boolean;
  /** Ignore the reference: send every document (a first load, or a reference that is lost). */
  full: boolean;
  /** Allow more deletions than `MAX_DELETE_SHARE` of the reference. */
  allowDeletes: boolean;
  batchSize: number;
  maxPending: number;
  memoryLimit: string | null;
  threads: number | null;
}

/** Above this share of the reference, deletions stop the refresh unless `--allow-deletes`. */
export const MAX_DELETE_SHARE = 0.02;
/** Keys per delete request. */
const DELETE_BATCH = 10_000;

/** The document fields, in schema order: what the hash covers. */
export const DOCUMENT_COLUMNS = Object.keys(BookDocSchema.shape);

export interface RefreshFiles {
  /** The document files, in priority order (`editions.parquet`, then `bnf-editions.parquet`). */
  sources: string[];
  /** The reference of the target index, or null to plan against an empty one. */
  reference: string | null;
  /** Written: the documents to add or replace. */
  upserts: string;
  /** Written: the keys to delete. */
  deletes: string;
}

export interface RefreshPlan {
  documents: number;
  referenced: number;
  added: number;
  changed: number;
  deleted: number;
  unchanged: number;
}

/** Every source as catalogue documents, the schema's columns in its order. */
export function documentsSql(sources: readonly string[]): string {
  const columns = DOCUMENT_COLUMNS.map((name) => `"${name}"`).join(', ');
  return sources
    .map((file) => `SELECT ${columns} FROM read_parquet(${sqlString(file)})`)
    .join('\nUNION ALL\n');
}

/** Key and content hash of each document of `documents` (a query). */
export function hashSql(documents: string): string {
  const fields = DOCUMENT_COLUMNS.map((name) => `"${name}" := "${name}"`).join(', ');
  return `SELECT key, md5(CAST(to_json(struct_pack(${fields})) AS VARCHAR)) AS hash FROM (${documents})`;
}

/** A regex of `@exlibris/shared` as a DuckDB (RE2) pattern. */
function rePattern(regex: RegExp): string {
  return sqlString(regex.source);
}

type Connection = Awaited<ReturnType<typeof openDuckDb>>['connection'];

/**
 * Table `current` (key, hash) of the sources, and its fingerprint: same documents, same
 * fingerprint, whatever the files' dates. Refuses duplicate keys and a key or work id the app's
 * schema would reject (an older app build rejects new id forms: see the roadmap).
 */
export async function hashSources(
  connection: Connection,
  sources: readonly string[],
): Promise<string> {
  const documents = documentsSql(sources);
  await connection.run(`CREATE OR REPLACE TABLE current AS ${hashSql(documents)}`);
  const duplicates = Number(
    await queryValue(connection, 'SELECT count(*) - count(DISTINCT key) FROM current'),
  );
  if (duplicates > 0) throw new Error(`${formatCount(duplicates)} duplicate keys in the sources`);
  const invalid = Number(
    await queryValue(
      connection,
      `SELECT count(*) FROM (${documents}) WHERE NOT regexp_full_match(key, ${rePattern(BOOK_KEY_REGEX)})
        OR NOT regexp_full_match(id, ${rePattern(WORK_ID_REGEX)})`,
    ),
  );
  if (invalid > 0)
    throw new Error(
      `${formatCount(invalid)} documents have a key or work id the app does not accept: widen ` +
        'BOOK_KEY_REGEX / WORK_ID_REGEX (and ship an app build) before sending them',
    );
  return String(
    await queryValue(
      connection,
      `SELECT count(*) || ':' || CAST(sum(CAST(hash(key || hash) AS HUGEINT)) AS VARCHAR) FROM current`,
    ),
  );
}

/**
 * Compares table `current` (`hashSources`) with the reference: files `upserts` (the new and
 * changed documents, whole) and `deletes` (the keys that are gone).
 */
export async function planRefresh(
  connection: Connection,
  files: RefreshFiles,
): Promise<RefreshPlan> {
  const documents = documentsSql(files.sources);

  await connection.run(
    files.reference
      ? `CREATE OR REPLACE TABLE reference AS SELECT key, hash FROM read_parquet(${sqlString(files.reference)})`
      : 'CREATE OR REPLACE TABLE reference (key VARCHAR, hash VARCHAR)',
  );
  await connection.run(`CREATE OR REPLACE TABLE changes AS
SELECT c.key, r.key IS NULL AS added
FROM current c LEFT JOIN reference r USING (key)
WHERE r.key IS NULL OR r.hash <> c.hash`);
  await connection.run(`COPY (
SELECT d.* FROM (${documents}) d SEMI JOIN changes USING (key)
) TO ${sqlString(files.upserts)} (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE 100000)`);
  await connection.run(`COPY (
SELECT key FROM reference ANTI JOIN current USING (key) ORDER BY key
) TO ${sqlString(files.deletes)} (FORMAT parquet)`);

  const count = async (sql: string) => Number(await queryValue(connection, sql));
  const documentsCount = await count('SELECT count(*) FROM current');
  const added = await count('SELECT count(*) FROM changes WHERE added');
  const changed = await count('SELECT count(*) FROM changes WHERE NOT added');
  return {
    documents: documentsCount,
    referenced: await count('SELECT count(*) FROM reference'),
    added,
    changed,
    deleted: await count(`SELECT count(*) FROM read_parquet(${sqlString(files.deletes)})`),
    unchanged: documentsCount - added - changed,
  };
}

/** Whether the deletions of a plan need `--allow-deletes`. */
export function tooManyDeletes(plan: RefreshPlan): boolean {
  return plan.referenced > 0 && plan.deleted > plan.referenced * MAX_DELETE_SHARE;
}

/** One reference per instance + index: `refresh-<hash>.parquet`. */
export function referenceName(url: string, index: string): string {
  const target = `${url.replace(/\/+$/, '')}|${index}`;
  return `refresh-${createHash('sha256').update(target).digest('hex').slice(0, 12)}`;
}

interface PlanState {
  /** The inputs the plan was made from: same inputs, same plan, and the push resumes. */
  signature: string;
  plan: RefreshPlan;
}

/** The documents' fingerprint and the reference file: equal, the plan stands. */
function planSignature(fingerprint: string, files: RefreshFiles): string {
  const reference = files.reference ? JSON.stringify(fileIdentity(files.reference)) : 'none';
  return `${fingerprint}|${reference}`;
}

function printPlan(plan: RefreshPlan): void {
  console.log(
    `  ${formatCount(plan.documents)} documents: ${formatCount(plan.added)} new, ` +
      `${formatCount(plan.changed)} changed, ${formatCount(plan.unchanged)} unchanged; ` +
      `${formatCount(plan.deleted)} of the ${formatCount(plan.referenced)} sent before are gone`,
  );
}

async function deleteKeys(config: MeiliConfig, index: string, file: string): Promise<void> {
  const db = await openDuckDb(':memory:', {
    memoryLimit: null,
    threads: null,
    tempDirectory: path.dirname(file),
  });
  try {
    const keys = (
      await db.connection.runAndReadAll(`SELECT key FROM read_parquet(${sqlString(file)})`)
    )
      .getRowsJS()
      .map((row) => String(row[0]));
    if (keys.length === 0) return;
    const client = createClient(config);
    console.log(`Deleting ${formatCount(keys.length)} documents from "${index}"`);
    // Deleting a key that is already gone does nothing: a rerun starts over safely.
    for (let start = 0; start < keys.length; start += DELETE_BATCH) {
      const task = await client
        .index(index)
        .deleteDocuments(keys.slice(start, start + DELETE_BATCH));
      await waitSucceeded(client, task.taskUid, `Deleting documents from "${index}"`);
    }
  } finally {
    db.close();
  }
}

export async function refresh(
  config: MeiliConfig,
  paths: Paths,
  options: RefreshOptions,
): Promise<RefreshPlan | null> {
  const started = Date.now();
  const engine = { memoryLimit: options.memoryLimit, threads: options.threads };
  const name = referenceName(config.url, options.index);
  const reference = path.join(paths.buildDir, `${name}.parquet`);
  const stateFile = path.join(paths.buildDir, `${name}.json`);
  // Its own checkpoint: never shares push-state.json with a push running beside it.
  const pushState = path.join(paths.buildDir, `${name}-push.json`);

  // 1. The sources: each step skips what is already up to date.
  if (!options.skipDownload) {
    await download(paths, 'latest');
    await bnfDownload(paths);
  }
  await build(paths, { date: 'latest', force: false, ...engine });
  await bnfBuild(paths, engine);
  // Names of the new editions' authors the dumps lack; a second build uses them.
  const authors = await bnfAuthors(paths);
  if (authors.named > 0) await bnfBuild(paths, engine);

  // 2. The plan.
  if (!options.full && !options.baseline && !existsSync(reference))
    throw new Error(
      `No reference for ${config.url} index "${options.index}" (${reference}). If the index ` +
        'already holds the current files, run `refresh --baseline`; to send every document, ' +
        'run `refresh --full`.',
    );
  const files: RefreshFiles = {
    sources: [paths.parquet, ...(existsSync(paths.bnfParquet) ? [paths.bnfParquet] : [])],
    reference: options.full || options.baseline || !existsSync(reference) ? null : reference,
    upserts: path.join(paths.buildDir, `${name}-upserts.parquet`),
    deletes: path.join(paths.buildDir, `${name}-deletes.parquet`),
  };
  const db = await openDuckDb(path.join(paths.buildDir, `${name}.duckdb`), {
    ...engine,
    tempDirectory: paths.tmpDir,
  });
  try {
    console.log('Hashing the documents');
    const signature = planSignature(await hashSources(db.connection, files.sources), files);
    const saveReference = async () => {
      await db.connection.run(
        `COPY (SELECT key, hash FROM current ORDER BY key) TO ${sqlString(`${reference}.tmp`)} (FORMAT parquet)`,
      );
      renameSync(`${reference}.tmp`, reference);
      for (const file of [files.upserts, files.deletes, stateFile, pushState])
        rmSync(file, { force: true });
    };
    if (options.baseline) {
      await saveReference();
      console.log(`Reference recorded (${reference}): nothing sent`);
      return null;
    }

    const saved = existsSync(stateFile)
      ? (JSON.parse(readFileSync(stateFile, 'utf8')) as PlanState)
      : null;
    let plan: RefreshPlan;
    if (saved?.signature === signature && existsSync(files.upserts) && existsSync(files.deletes)) {
      plan = saved.plan;
      console.log('Plan unchanged since the last run: resuming it');
    } else {
      console.log(`Comparing the sources with ${files.reference ?? 'an empty index'}`);
      plan = await planRefresh(db.connection, files);
      writeFileSync(stateFile, `${JSON.stringify({ signature, plan }, null, 2)}\n`);
    }
    printPlan(plan);

    if (options.dryRun) {
      console.log(`Dry run: nothing sent. Files: ${files.upserts}, ${files.deletes}`);
      return plan;
    }
    if (tooManyDeletes(plan) && !options.allowDeletes)
      throw new Error(
        `${formatCount(plan.deleted)} documents would be deleted, more than ` +
          `${MAX_DELETE_SHARE * 100}% of the index: check the sources, then rerun with --allow-deletes`,
      );

    // 3. Send, delete, then move the reference.
    if (plan.added + plan.changed > 0)
      await push(
        config,
        { ...paths, parquet: files.upserts, pushState },
        {
          index: options.index,
          limit: null,
          language: null,
          fields: null,
          batchSize: options.batchSize,
          maxPending: options.maxPending,
        },
      );
    await deleteKeys(config, options.index, files.deletes);
    await saveReference();
    console.log(`Refresh done in ${formatDuration((Date.now() - started) / 1000)}`);
    return plan;
  } finally {
    db.close();
  }
}
