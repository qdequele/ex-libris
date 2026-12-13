import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { FileIdentity } from './build.ts';

/** Documents confirmed (task succeeded) per Meilisearch URL + index + parquet file. */
export interface PushCheckpoint {
  pushed: number;
  total: number;
  updatedAt: string;
}

export type PushState = Record<string, PushCheckpoint>;

/**
 * A rebuilt parquet (new size or mtime), another instance/index, another language filter or
 * another set of fields starts from zero: a filtered push counts its own rows.
 */
export function checkpointKey(
  url: string,
  index: string,
  parquet: FileIdentity,
  language: string | null = null,
  fields: readonly string[] | null = null,
): string {
  const base = `${url.replace(/\/+$/, '')}|${index}|parquet:${parquet.size}:${parquet.mtimeMs}`;
  const withLanguage = language ? `${base}|lang:${language}` : base;
  return fields ? `${withLanguage}|fields:${fields.join(',')}` : withLanguage;
}

export function readPushState(file: string): PushState {
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, 'utf8')) as PushState;
}

export function writePushState(file: string, state: PushState): void {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

/** Rows `[start, end)` of the parquet file left to push. */
export function pushRange(args: { pushed: number; total: number; limit: number | null }): {
  start: number;
  end: number;
} {
  const end = Math.min(args.limit ?? args.total, args.total);
  return { start: Math.min(args.pushed, end), end };
}
