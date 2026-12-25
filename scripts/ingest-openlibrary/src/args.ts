import { parseArgs } from 'node:util';
import { BOOKS_INDEX, BOOKS_PRIMARY_KEY, BookDocSchema } from '@exlibris/shared';

export const COMMANDS = [
  'download',
  'build',
  'setup',
  'push',
  'all',
  'bnf-download',
  'bnf-build',
  'bnf-authors',
  'bnf-push',
  'bnf-update',
  'refresh',
] as const;
export type Command = (typeof COMMANDS)[number];

export interface Options {
  /** `latest` or a dump date (`YYYY-MM-DD`, or any token used in the file names). */
  date: string;
  index: string;
  limit: number | null;
  /** Push only the works with an edition in this MARC language code (`fre`). */
  language: string | null;
  batchSize: number;
  /** Batches kept waiting in Meilisearch's queue, merged into its next indexing batch. */
  maxPending: number;
  /**
   * Push only these document fields (and `key`), as a partial update, for the documents where
   * one of them has a value: refreshes derived fields without resending whole documents.
   */
  fields: string[] | null;
  /** `refresh`: see `RefreshOptions`. */
  skipDownload: boolean;
  dryRun: boolean;
  baseline: boolean;
  full: boolean;
  allowDeletes: boolean;
  force: boolean;
  /** `bnf-update`: first day read, `YYYY-MM-DD`. */
  since: string;
  dataDir: string | null;
  memoryLimit: string | null;
  threads: number | null;
}

/**
 * Every waiting payload (at most 20 MB) sits on the instance's disk until it is indexed: the
 * default queue holds at most about 1.3 GB, plus the batch being indexed.
 */
export const DEFAULT_MAX_PENDING = 64;

/**
 * `bnf-update` runs weekly and reads two weeks: a missed run is caught up by the next one.
 */
export const DEFAULT_UPDATE_DAYS = 14;

export type ParsedArgs = { command: 'help' } | { command: Command; options: Options };

export const USAGE = `Usage: pnpm ingest <command> [options]

Commands:
  download   Download (or resume) the Open Library authors, works and editions dumps
  build      Transform the dumps into data/build/editions.parquet (DuckDB, resumable)
  setup      Create the catalogue and library indexes, their settings and the Edge Functions keys
  push       Send the parquet documents to Meilisearch (resumable)
  all        download, build, setup, then push

  bnf-download  Download the data.bnf.fr dumps (editions, contributions, persons)
  bnf-build     Build data/build/bnf-editions.parquet: BnF editions whose ISBN is missing from
                editions.parquet, attached to an Open Library work by title and author, else
                to a work of their own
  bnf-authors   Ask the BnF catalogue for the author names the dumps lack (after bnf-build;
                run bnf-build again to use them)
  bnf-push      Send bnf-editions.parquet to Meilisearch (same options as push)

  bnf-update    Add the books the BnF catalogued lately, from its API: no dump, no build, a few
                minutes (what the weekly GitHub Action runs)

  refresh       Bring an index up to date in one go: download the new dumps (Open Library,
                BnF), rebuild, ask for the missing author names, then send only the new and
                changed documents and delete those that are gone (resumable)

Options:
  --date <YYYY-MM-DD|latest>  Dump date (download, build; default: latest)
  --index <uid>               Target index (setup, push; default: exlibris_editions)
  --limit <n>                 Push only the n most-edited works (push)
  --language <code>           Push only the works with an edition in this MARC language,
                              e.g. fre (push; combines with --limit)
  --batch-size <n>            Documents per batch (push; default: 10000)
  --max-pending <n>           Batches kept waiting in Meilisearch's queue (push; default: 64)
  --fields <a,b,…>            Send only these fields (and key) as a partial update, for the
                              documents where one of them has a value, e.g. thema,dewey,lcc (push)
  --force                     Rebuild every build step (build)
  --skip-download             Use the dumps on disk (refresh)
  --since <YYYY-MM-DD>        First day read (bnf-update; default: 14 days ago)
  --dry-run                   Plan and report, send nothing (refresh, bnf-update)
  --baseline                  Record the current documents as what the index holds (refresh)
  --full                      Send every document, ignoring what was sent before (refresh)
  --allow-deletes             Allow deleting more than 2% of the index (refresh)
  --data-dir <path>           Data directory (default: <repo>/data)
  --memory-limit <size>       DuckDB memory_limit, e.g. 12GB (build; default: half the RAM)
  --threads <n>               DuckDB threads (build; default: all cores)
  -h, --help                  Show this help

Environment: MEILI_URL, MEILI_ADMIN_KEY (read from the repository's .env). MEILI_SEARCH_KEY:
bnf-update searches with it when MEILI_ADMIN_KEY may not (the backend key).`;

function positiveInt(name: string, value: string | undefined): number | null {
  if (value === undefined) return null;
  if (!/^\d+$/.test(value) || Number(value) <= 0) {
    throw new Error(`--${name} must be a positive integer, got "${value}"`);
  }
  return Number(value);
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

/** `--fields`: document fields of `BookDocSchema`, `key` excluded (always sent). */
function parseFields(value: string): string[] {
  const known = Object.keys(BookDocSchema.shape).filter((name) => name !== BOOKS_PRIMARY_KEY);
  const fields = [...new Set(value.split(',').map((name) => name.trim()))];
  const unknown = fields.filter((name) => !known.includes(name));
  if (fields.length === 0 || unknown.length > 0)
    throw new Error(`Invalid --fields "${value}": expected some of ${known.join(', ')}`);
  return fields;
}

export function parseCliArgs(argv: readonly string[]): ParsedArgs {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      date: { type: 'string' },
      index: { type: 'string' },
      limit: { type: 'string' },
      language: { type: 'string' },
      'batch-size': { type: 'string' },
      'max-pending': { type: 'string' },
      fields: { type: 'string' },
      'skip-download': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      baseline: { type: 'boolean' },
      full: { type: 'boolean' },
      'allow-deletes': { type: 'boolean' },
      force: { type: 'boolean' },
      since: { type: 'string' },
      'data-dir': { type: 'string' },
      'memory-limit': { type: 'string' },
      threads: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  const [command, ...extra] = positionals;
  if (values.help || command === undefined || command === 'help') return { command: 'help' };
  if (!(COMMANDS as readonly string[]).includes(command)) {
    throw new Error(`Unknown command "${command}"`);
  }
  if (extra.length > 0) throw new Error(`Unexpected argument "${extra[0]}"`);

  const date = values.date ?? 'latest';
  if (date !== 'latest' && !/^[\w-]+$/.test(date)) throw new Error(`Invalid --date "${date}"`);
  const index = values.index ?? BOOKS_INDEX;
  if (!/^[\w-]+$/.test(index)) throw new Error(`Invalid --index "${index}"`);
  const language = values.language ?? null;
  if (language !== null && !/^[a-z]{3}$/.test(language))
    throw new Error(`Invalid --language "${language}": expected a MARC code such as fre`);
  const since = values.since ?? daysAgo(DEFAULT_UPDATE_DAYS);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || Number.isNaN(Date.parse(since)))
    throw new Error(`Invalid --since "${since}": expected YYYY-MM-DD`);
  const fields = values.fields === undefined ? null : parseFields(values.fields);
  if ([values.baseline, values.full, values['dry-run']].filter(Boolean).length > 1)
    throw new Error('--baseline, --full and --dry-run exclude each other');

  return {
    command: command as Command,
    options: {
      date,
      index,
      limit: positiveInt('limit', values.limit),
      language,
      batchSize: positiveInt('batch-size', values['batch-size']) ?? 10_000,
      maxPending: positiveInt('max-pending', values['max-pending']) ?? DEFAULT_MAX_PENDING,
      fields,
      skipDownload: values['skip-download'] ?? false,
      dryRun: values['dry-run'] ?? false,
      baseline: values.baseline ?? false,
      full: values.full ?? false,
      allowDeletes: values['allow-deletes'] ?? false,
      force: values.force ?? false,
      since,
      dataDir: values['data-dir'] ?? null,
      memoryLimit: values['memory-limit'] ?? null,
      threads: positiveInt('threads', values.threads),
    },
  };
}
