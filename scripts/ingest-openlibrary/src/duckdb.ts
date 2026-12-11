import { mkdirSync } from 'node:fs';
import os from 'node:os';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';

export interface DuckDbOptions {
  memoryLimit: string | null;
  threads: number | null;
  tempDirectory: string;
}

export function defaultMemoryLimit(): string {
  return `${Math.max(1, Math.floor(os.totalmem() / 2 / 1024 ** 3))}GB`;
}

export interface DuckDb {
  connection: DuckDBConnection;
  close(): void;
}

export async function openDuckDb(file: string, options: DuckDbOptions): Promise<DuckDb> {
  mkdirSync(options.tempDirectory, { recursive: true });
  const config: Record<string, string> = {
    memory_limit: options.memoryLimit ?? defaultMemoryLimit(),
    temp_directory: options.tempDirectory,
    // Lets the aggregations and joins run in parallel and spill; the export has its own ORDER BY.
    preserve_insertion_order: 'false',
  };
  if (options.threads) config.threads = String(options.threads);
  const instance = await DuckDBInstance.create(file, config);
  const connection = await instance.connect();
  // Needed for `connection.progress`; printing stays off.
  await connection.run('SET enable_progress_bar = true; SET enable_progress_bar_print = false');
  return {
    connection,
    close() {
      connection.closeSync();
      instance.closeSync();
    },
  };
}

export async function queryRows(
  connection: DuckDBConnection,
  sql: string,
): Promise<Record<string, unknown>[]> {
  const reader = await connection.runAndReadAll(sql);
  return reader.getRowObjectsJS();
}

export async function queryValue<T>(connection: DuckDBConnection, sql: string): Promise<T> {
  const reader = await connection.runAndReadAll(sql);
  return reader.getRowsJS()[0]?.[0] as T;
}
