import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import type { DuckDBConnection } from '@duckdb/node-api';
import { openDuckDb, queryRows, queryValue } from './duckdb.ts';
import { formatCount, formatDuration } from './format.ts';
import { findDumps, type Paths } from './paths.ts';
import {
  buildSteps,
  macros,
  MAX_ISBNS_PER_WORK,
  sqlString,
  statsSql,
  type BuildFiles,
  type Step,
} from './sql.ts';

export interface BuildOptions {
  date: string;
  force: boolean;
  memoryLimit: string | null;
  threads: number | null;
}

export interface FileIdentity {
  size: number;
  mtimeMs: number;
}

export function fileIdentity(file: string): FileIdentity {
  const stats = statSync(file);
  return { size: stats.size, mtimeMs: Math.round(stats.mtimeMs) };
}

/**
 * A step's signature changes with its SQL (or the macros'), one of the dump files it reads
 * (size or mtime) or the signature of a step it depends on. Equal signature + existing
 * output = the step is skipped.
 */
export function stepSignature(
  step: Pick<Step, 'name' | 'sql'>,
  files: Record<string, FileIdentity>,
  dependencies: Record<string, string>,
  macrosSql: string,
): string {
  const payload = JSON.stringify({
    step: step.name,
    sql: step.sql,
    macros: macrosSql,
    files,
    dependencies,
  });
  return createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

export function shouldRunStep(args: {
  force: boolean;
  outputExists: boolean;
  recordedSignature: string | null;
  signature: string;
}): boolean {
  return args.force || !args.outputExists || args.recordedSignature !== args.signature;
}

async function outputExists(
  connection: DuckDBConnection,
  step: Step,
  files: BuildFiles,
): Promise<boolean> {
  if (step.name === 'export') return existsSync(files.parquet);
  const count = await queryValue<bigint>(
    connection,
    `SELECT count(*) FROM duckdb_tables() WHERE table_name = ${sqlString(step.name)} AND NOT temporary`,
  );
  return count > 0n;
}

async function rejectedLines(connection: DuckDBConnection, step: Step): Promise<number> {
  if (step.reads.length === 0) return 0;
  try {
    const rows = await queryRows(
      connection,
      `SELECT line, error_type, left(error_message, 200) AS message FROM rejects_${step.name} LIMIT 3`,
    );
    for (const row of rows)
      console.warn(`    rejected line ${row.line}: ${row.error_type} ${row.message}`);
    return Number(
      await queryValue<bigint>(connection, `SELECT count(DISTINCT line) FROM rejects_${step.name}`),
    );
  } catch {
    return 0; // no rejects table: nothing was rejected
  }
}

async function runWithProgress(
  connection: DuckDBConnection,
  label: string,
  sql: string,
): Promise<void> {
  const started = Date.now();
  const timer = setInterval(() => {
    const { percentage } = connection.progress;
    const elapsed = (Date.now() - started) / 1000;
    const eta =
      percentage > 1 ? ` — ETA ${formatDuration((elapsed * (100 - percentage)) / percentage)}` : '';
    console.log(
      `  ${label}: ${percentage >= 0 ? `${percentage.toFixed(1)}%` : '…'} after ${formatDuration(elapsed)}${eta}`,
    );
  }, 30_000);
  try {
    await connection.run(sql);
  } finally {
    clearInterval(timer);
  }
}

export interface BuildStats {
  work_rows: number;
  documents: number;
  documents_with_editions: number;
  works_skipped_without_title: number;
  works_skipped_invalid_id: number;
  edition_rows: number;
  editions_without_work: number;
  works_isbns_truncated: number;
}

export interface BuildResult {
  /** Steps that ran (the others were up to date). */
  ran: string[];
  stats: BuildStats;
}

export async function build(paths: Paths, options: BuildOptions): Promise<BuildResult> {
  const dumps = findDumps(paths, options.date);
  mkdirSync(paths.buildDir, { recursive: true });
  const files: BuildFiles = { ...dumps, parquet: paths.parquet };
  const macrosSql = macros(new Date().getFullYear() + 1);

  console.log(`Building ${paths.parquet}`);
  for (const file of Object.values(dumps)) console.log(`  from ${path.basename(file)}`);

  const db = await openDuckDb(paths.database, {
    memoryLimit: options.memoryLimit,
    threads: options.threads,
    tempDirectory: paths.tmpDir,
  });
  const { connection } = db;
  try {
    await connection.run(macrosSql);
    await connection.run(`CREATE TABLE IF NOT EXISTS _build_steps (
      step VARCHAR PRIMARY KEY, signature VARCHAR, row_count BIGINT, seconds DOUBLE, finished_at TIMESTAMP)`);

    const signatures: Record<string, string> = {};
    const ran: string[] = [];
    const buildStarted = Date.now();
    for (const step of buildSteps(files)) {
      const signature = stepSignature(
        step,
        Object.fromEntries(step.reads.map((kind) => [kind, fileIdentity(files[kind])])),
        Object.fromEntries(step.dependsOn.map((name) => [name, signatures[name] ?? ''])),
        macrosSql,
      );
      signatures[step.name] = signature;

      const recorded = (
        await queryRows(
          connection,
          `SELECT signature, row_count, seconds FROM _build_steps WHERE step = ${sqlString(step.name)}`,
        )
      )[0];
      const run = shouldRunStep({
        force: options.force,
        outputExists: await outputExists(connection, step, files),
        recordedSignature: (recorded?.signature as string | undefined) ?? null,
        signature,
      });
      if (!run) {
        console.log(
          `• ${step.name}: up to date (${formatCount(recorded?.row_count as bigint)} rows), skipped`,
        );
        continue;
      }

      console.log(`• ${step.name}: running…`);
      ran.push(step.name);
      const started = Date.now();
      await runWithProgress(connection, step.name, step.sql);
      if (step.name === 'export') {
        renameSync(`${files.parquet}.tmp`, files.parquet);
      }
      const rows = await queryValue<bigint>(
        connection,
        step.countSql.replace(`${files.parquet}.tmp`, files.parquet),
      );
      const seconds = (Date.now() - started) / 1000;
      const rejected = await rejectedLines(connection, step);
      await connection.run(
        `INSERT OR REPLACE INTO _build_steps VALUES (${sqlString(step.name)}, ${sqlString(signature)}, ${rows}, ${seconds}, now())`,
      );
      const rate =
        step.reads.length > 0 ? ` (${formatCount(Math.round(Number(rows) / seconds))} rows/s)` : '';
      console.log(
        `• ${step.name}: ${formatCount(rows)} rows in ${formatDuration(seconds)}${rate}` +
          (rejected > 0 ? ` — ${formatCount(rejected)} malformed lines skipped` : ''),
      );
    }
    rmSync(`${files.parquet}.tmp`, { force: true });

    const row = (await queryRows(connection, statsSql(files.parquet)))[0] ?? {};
    const stats = Object.fromEntries(
      Object.entries(row).map(([k, v]) => [k, Number(v)]),
    ) as unknown as BuildStats;
    console.log(`\nBuild finished in ${formatDuration((Date.now() - buildStarted) / 1000)}`);
    const lines: [string, number][] = [
      ['works in dump', stats.work_rows],
      ['documents (editions and works)', stats.documents],
      ['documents of works with editions', stats.documents_with_editions],
      ['works skipped, no title', stats.works_skipped_without_title],
      ['works skipped, invalid id', stats.works_skipped_invalid_id],
      ['editions in dump', stats.edition_rows],
      ['editions without a work', stats.editions_without_work],
      [`works with > ${MAX_ISBNS_PER_WORK} ISBNs (truncated)`, stats.works_isbns_truncated],
    ];
    for (const [label, value] of lines)
      console.log(`  ${`${label}:`.padEnd(40)} ${formatCount(value)}`);
    return { ran, stats };
  } finally {
    db.close();
  }
}
