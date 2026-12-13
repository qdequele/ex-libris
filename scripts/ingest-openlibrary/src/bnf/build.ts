import { existsSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { openDuckDb, queryRows, queryValue } from '../duckdb.ts';
import { formatCount, formatDuration } from '../format.ts';
import type { Paths } from '../paths.ts';
import { macros } from '../sql.ts';
import { bnfCataloguePersonsFile } from './authors.ts';
import { BNF_DUMPS, type BnfDumpKind } from './download.ts';
import { BNF_PREDICATES, extractTriples } from './extract.ts';
import { BNF_MACROS, bnfSteps, bnfStatsSql, type BnfFiles } from './sql.ts';

export interface BnfBuildOptions {
  memoryLimit: string | null;
  threads: number | null;
}

export interface BnfStats {
  /** BnF records with at least one valid ISBN. */
  records_with_isbn: number;
  isbns: number;
  /** Records with an ISBN the catalogue already has. */
  records_known: number;
  /** Editions the catalogue lacks, one per set of ISBNs. */
  editions_new: number;
  /** New editions attached to an Open Library work. */
  editions_matched: number;
  works_matched: number;
  isbns_matched: number;
  /** New editions in a work only the BnF describes. */
  editions_bnf_works: number;
  works_bnf: number;
  editions_without_author: number;
  isbns_bnf_works: number;
}

const KINDS = Object.keys(BNF_DUMPS) as BnfDumpKind[];

export function bnfTriplesFile(paths: Paths, kind: BnfDumpKind): string {
  return path.join(paths.bnfDir, `${kind}.nt`);
}

/** Filters the archives into `data/bnf/<kind>.nt`; a filtered file without its archive is used as is. */
async function extractAll(paths: Paths): Promise<void> {
  for (const kind of KINDS) {
    const archive = path.join(paths.bnfDir, BNF_DUMPS[kind]);
    const target = bnfTriplesFile(paths, kind);
    if (existsSync(archive)) await extractTriples(archive, target, BNF_PREDICATES[kind]);
    else if (!existsSync(target))
      throw new Error(`${archive} not found: run \`pnpm ingest bnf-download\` first`);
  }
}

export async function bnfBuild(paths: Paths, options: BnfBuildOptions): Promise<BnfStats> {
  if (!existsSync(paths.parquet))
    throw new Error(`${paths.parquet} not found: run \`pnpm ingest build\` first`);
  mkdirSync(paths.buildDir, { recursive: true });
  await extractAll(paths);

  const files: BnfFiles = {
    editions: bnfTriplesFile(paths, 'editions'),
    contributions: bnfTriplesFile(paths, 'contributions'),
    authors: [
      ...(['persons', 'elementary_persons', 'organizations'] as const).map((kind) =>
        bnfTriplesFile(paths, kind),
      ),
      // The names `bnf-authors` asked the catalogue for, when it has run.
      ...[bnfCataloguePersonsFile(paths)].filter((file) => existsSync(file)),
    ],
    catalogue: paths.parquet,
    parquet: paths.bnfParquet,
  };
  console.log(`Building ${files.parquet}`);
  const db = await openDuckDb(paths.bnfDatabase, {
    memoryLimit: options.memoryLimit,
    threads: options.threads,
    tempDirectory: paths.tmpDir,
  });
  const { connection } = db;
  try {
    await connection.run(macros(new Date().getFullYear() + 1));
    await connection.run(BNF_MACROS);
    const started = Date.now();
    for (const step of bnfSteps(files)) {
      const stepStarted = Date.now();
      console.log(`• ${step.name}: running…`);
      await connection.run(step.sql);
      const rows = await queryValue<bigint>(connection, step.countSql);
      console.log(
        `• ${step.name}: ${formatCount(rows)} rows in ${formatDuration((Date.now() - stepStarted) / 1000)}`,
      );
    }
    // Renamed once written: a crash never leaves a truncated file behind.
    renameSync(`${files.parquet}.tmp`, files.parquet);

    const row = (await queryRows(connection, bnfStatsSql(files)))[0] ?? {};
    const stats = Object.fromEntries(
      Object.entries(row).map(([k, v]) => [k, Number(v)]),
    ) as unknown as BnfStats;
    console.log(`\nBnF build finished in ${formatDuration((Date.now() - started) / 1000)}`);
    const lines: [string, number][] = [
      ['BnF records with an ISBN', stats.records_with_isbn],
      ['distinct ISBNs', stats.isbns],
      ['records already in the catalogue', stats.records_known],
      ['new editions (one per ISBN set)', stats.editions_new],
      ['in an Open Library work', stats.editions_matched],
      ['  works they attach to', stats.works_matched],
      ['  ISBNs added', stats.isbns_matched],
      ['in a work only the BnF describes', stats.editions_bnf_works],
      ['  works', stats.works_bnf],
      ['  editions without an author name', stats.editions_without_author],
      ['  ISBNs added', stats.isbns_bnf_works],
    ];
    for (const [label, value] of lines)
      console.log(`  ${`${label}:`.padEnd(40)} ${formatCount(value)}`);
    return stats;
  } finally {
    db.close();
  }
}
