import path from 'node:path';
import { bnfAuthors } from './bnf/authors.ts';
import { bnfBuild } from './bnf/build.ts';
import { bnfDownload } from './bnf/download.ts';
import { bnfUpdate } from './bnf/update.ts';
import { build } from './build.ts';
import { download } from './download.ts';
import { parseCliArgs, USAGE } from './args.ts';
import { meiliConfigFromEnv } from './meili.ts';
import { resolvePaths } from './paths.ts';
import { push } from './push.ts';
import { refresh } from './refresh.ts';
import { setup } from './setup.ts';

async function main(argv: readonly string[]): Promise<void> {
  let args: ReturnType<typeof parseCliArgs>;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    console.error(USAGE);
    throw error;
  }
  if (args.command === 'help') {
    console.log(USAGE);
    return;
  }
  const { command, options } = args;
  // `pnpm ingest` runs in this package's directory: resolve a relative path from where it was typed.
  const dataDir = options.dataDir ?? process.env.OL_DATA_DIR;
  const paths = resolvePaths(
    dataDir ? path.resolve(process.env.INIT_CWD ?? process.cwd(), dataDir) : null,
  );
  // Checked before a multi-hour download or build, not after.
  const meili = ['setup', 'push', 'all', 'bnf-push', 'bnf-update', 'refresh'].includes(command)
    ? meiliConfigFromEnv()
    : null;

  if (command === 'download' || command === 'all') await download(paths, options.date);
  if (command === 'build' || command === 'all') {
    await build(paths, {
      // `all` builds what it has just downloaded; resolved again from the files on disk.
      date: options.date,
      force: options.force,
      memoryLimit: options.memoryLimit,
      threads: options.threads,
    });
  }
  if (meili && (command === 'setup' || command === 'all')) await setup(meili, options.index);
  if (command === 'bnf-download') await bnfDownload(paths);
  if (command === 'bnf-authors') await bnfAuthors(paths);
  if (command === 'bnf-build') {
    await bnfBuild(paths, { memoryLimit: options.memoryLimit, threads: options.threads });
  }
  if (meili && (command === 'push' || command === 'all' || command === 'bnf-push')) {
    // The BnF documents have the catalogue's shape: same push, same checkpoint file.
    const source = command === 'bnf-push' ? { ...paths, parquet: paths.bnfParquet } : paths;
    await push(meili, source, {
      index: options.index,
      limit: options.limit,
      language: options.language,
      batchSize: options.batchSize,
      maxPending: options.maxPending,
      fields: options.fields,
    });
  }
  if (meili && command === 'bnf-update') {
    await bnfUpdate(meili, process.env.MEILI_SEARCH_KEY || meili.apiKey, {
      index: options.index,
      since: options.since,
      dryRun: options.dryRun,
    });
  }
  if (meili && command === 'refresh') {
    await refresh(meili, paths, {
      index: options.index,
      skipDownload: options.skipDownload,
      dryRun: options.dryRun,
      baseline: options.baseline,
      full: options.full,
      allowDeletes: options.allowDeletes,
      batchSize: options.batchSize,
      maxPending: options.maxPending,
      memoryLimit: options.memoryLimit,
      threads: options.threads,
    });
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(`\nError: ${error instanceof Error ? error.message : String(error)}`);
  if (process.env.DEBUG && error instanceof Error) console.error(error.stack);
  process.exitCode = 1;
});
