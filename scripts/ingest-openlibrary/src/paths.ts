import { readdirSync } from 'node:fs';
import path from 'node:path';

export const DUMP_KINDS = ['authors', 'works', 'editions'] as const;
export type DumpKind = (typeof DUMP_KINDS)[number];

export interface Paths {
  dataDir: string;
  dumpsDir: string;
  buildDir: string;
  tmpDir: string;
  database: string;
  parquet: string;
  pushState: string;
  /** BnF dumps (`.tar.gz`) and the triples filtered out of them. */
  bnfDir: string;
  bnfDatabase: string;
  /** The BnF editions the catalogue lacks, as catalogue documents ready to push. */
  bnfParquet: string;
}

const REPO_DATA_DIR = path.resolve(import.meta.dirname, '../../../data');

export function resolvePaths(dataDir: string | null): Paths {
  const root = path.resolve(dataDir ?? REPO_DATA_DIR);
  const buildDir = path.join(root, 'build');
  return {
    dataDir: root,
    dumpsDir: path.join(root, 'openlibrary'),
    buildDir,
    tmpDir: path.join(buildDir, 'tmp'),
    database: path.join(buildDir, 'staging.duckdb'),
    parquet: path.join(buildDir, 'editions.parquet'),
    pushState: path.join(buildDir, 'push-state.json'),
    bnfDir: path.join(root, 'bnf'),
    bnfDatabase: path.join(buildDir, 'bnf-staging.duckdb'),
    bnfParquet: path.join(buildDir, 'bnf-editions.parquet'),
  };
}

export function dumpFileName(kind: DumpKind, date: string): string {
  return `ol_dump_${kind}_${date}.txt.gz`;
}

/** The dump date to build from: `date` itself, or the latest date present for all three kinds. */
export function pickDumpDate(fileNames: readonly string[], date: string): string | null {
  const datesByKind = DUMP_KINDS.map(
    (kind) =>
      new Set(
        fileNames.flatMap((name) => {
          const match = new RegExp(`^ol_dump_${kind}_([\\w-]+)\\.txt\\.gz$`).exec(name);
          return match?.[1] ? [match[1]] : [];
        }),
      ),
  );
  const common = [...(datesByKind[0] ?? [])].filter((d) => datesByKind.every((set) => set.has(d)));
  if (date !== 'latest') return common.includes(date) ? date : null;
  return common.sort().at(-1) ?? null;
}

export function findDumps(paths: Paths, date: string): Record<DumpKind, string> {
  let names: string[] = [];
  try {
    names = readdirSync(paths.dumpsDir);
  } catch {
    // reported below
  }
  const picked = pickDumpDate(names, date);
  if (!picked) {
    throw new Error(
      `No complete set of authors/works/editions dumps${date === 'latest' ? '' : ` for ${date}`} in ${paths.dumpsDir}. Run \`pnpm ingest download\` first.`,
    );
  }
  return Object.fromEntries(
    DUMP_KINDS.map((kind) => [kind, path.join(paths.dumpsDir, dumpFileName(kind, picked))]),
  ) as Record<DumpKind, string>;
}
