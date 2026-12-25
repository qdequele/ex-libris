/**
 * `pnpm ingest bnf-update`: the books the BnF has catalogued lately, without the dumps.
 *
 * The full refresh needs both dumps (23 GB) and a build. This command asks the BnF catalogue's
 * SRU API for the records created or changed over the last days, and the index itself for what it
 * already holds, so it runs anywhere in minutes; a GitHub Action runs it every week.
 *
 * It keeps no state: the window is longer than the interval between two runs, and a book already
 * in the index is recognised by its key or its ISBN. A run that fails is caught up by the next.
 */
import { BOOKS_PRIMARY_KEY, BookDocSchema, type BookDoc } from '@exlibris/shared';
import { formatCount, formatDuration } from '../format.ts';
import { createClient, waitSucceeded, type MeiliConfig } from '../meili.ts';
import { MAX_ISBNS_PER_EDITION, MAX_TITLE_LENGTH, PREFERRED_COVER_LANGUAGE } from '../sql.ts';
import { BNF_SRU_URL } from './authors.ts';
import { bnfNorm, parseRecordPage, workIdOfRecord, type BnfRecord } from './records.ts';
import { BNF_KEY_PREFIX } from './sql.ts';

const PAGE_SIZE = 100;
const CONCURRENCY = 4;
/** The index also answers the app: title searches (about 150 ms each) take two of its threads. */
const SEARCH_CONCURRENCY = 2;
const ATTEMPTS = 4;
/** Share of the announced records a run may miss: the BnF edits its catalogue meanwhile. */
const MAX_MISSING_SHARE = 0.01;
/** ISBNs or keys per lookup, searches per request. */
const LOOKUP_BATCH = 500;
const SEARCH_BATCH = 25;
const SEARCH_LIMIT = 20;
/** Documents per request, far below Meilisearch Cloud's request size limit. */
const PUSH_BATCH = 10_000;
const MAX_AUTHORS = 20;
const MAX_AUTHOR_LENGTH = 200;
const MAX_PUBLISHER_LENGTH = 200;

/**
 * A catalogue document with the date the Licence Ouverte asks to credit: for a record read from
 * the API, its last change at the BnF (for a dump, the date of the dump).
 */
export type BnfDoc = BookDoc & { bnf_dump_date: string };
export type BnfPatch = Pick<BnfDoc, 'key'> & Partial<BnfDoc>;

export interface BnfUpdateOptions {
  index: string;
  /** First day read, `YYYY-MM-DD`. */
  since: string;
  dryRun: boolean;
  fetchFn?: typeof fetch;
  /** Pause before the nth retry. */
  retryDelayMs?: number;
}

/** What the command reads in the index. */
export interface Catalogue {
  byKeys(keys: readonly string[]): Promise<BookDoc[]>;
  byIsbns(isbns: readonly string[]): Promise<BookDoc[]>;
  /** One edition of each of these works. */
  byWorks(ids: readonly string[]): Promise<BookDoc[]>;
  /** For each query, the best works. */
  search(queries: readonly string[]): Promise<BookDoc[][]>;
  /** The largest `editions_count`, which `popularity` is relative to. */
  maxEditions(): Promise<number>;
}

export interface BnfUpdatePlan {
  additions: BnfDoc[];
  patches: BnfPatch[];
  /** Records whose ISBN the catalogue already has under another key. */
  known: number;
  /** Records already in the catalogue, unchanged. */
  unchanged: number;
  /** Additions attached to an Open Library work. */
  matched: number;
}

export function recordsUrl(since: string, start: number): string {
  const params = new URLSearchParams({
    version: '1.2',
    operation: 'searchRetrieve',
    // Changed, not created: a record gets its ISBN, or its author, some time after its creation.
    query: `bib.lastmodificationdate >= "${since.replaceAll('-', '')}" and bib.doctype all "a"`,
    recordSchema: 'unimarcxchange',
    maximumRecords: String(PAGE_SIZE),
    startRecord: String(start),
  });
  return `${BNF_SRU_URL}?${params.toString()}`;
}

/** Runs `task` on every item, a few at a time, results in order. */
async function mapPool<T, R>(
  items: readonly T[],
  task: (item: T) => Promise<R>,
  concurrency = CONCURRENCY,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) results[i] = await task(items[i] as T);
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return results;
}

/** Every text record created or changed since `since` that has an ISBN. */
export async function fetchRecords(
  since: string,
  fetchFn: typeof fetch,
  retryDelayMs = 2000,
): Promise<BnfRecord[]> {
  const maxYear = new Date().getFullYear() + 1;
  const page = async (start: number) => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      try {
        const response = await fetchFn(recordsUrl(since, start), {
          headers: { 'User-Agent': 'catalogue-ingest/1.0' },
          signal: AbortSignal.timeout(90_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return parseRecordPage(await response.text(), maxYear);
      } catch (error) {
        lastError = error;
        if (attempt < ATTEMPTS)
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
      }
    }
    throw new Error(
      `BnF catalogue API, record ${start}: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    );
  };

  const first = await page(1);
  // The BnF changes hundreds of records a day: none means the query no longer works.
  if (first.total === 0) throw new Error(`BnF catalogue API: no record changed since ${since}`);
  const starts: number[] = [];
  for (let start = 1 + PAGE_SIZE; start <= first.total; start += PAGE_SIZE) starts.push(start);
  const pages = [first, ...(await mapPool(starts, page))];
  const arks = new Set(pages.flatMap((p) => p.arks));
  console.log(`  ${formatCount(arks.size)} of ${formatCount(first.total)} records read`);
  if (arks.size < first.total * (1 - MAX_MISSING_SHARE))
    throw new Error(
      `BnF catalogue API: ${formatCount(arks.size)} records read out of ${formatCount(first.total)}`,
    );
  return [...new Map(pages.flatMap((p) => p.records).map((r) => [r.ark, r])).values()];
}

function clip(text: string | null, max: number): string | null {
  return text === null ? null : [...text].slice(0, max).join('').trim() || null;
}

function editionScore(record: BnfRecord): number {
  return (record.languages.includes(PREFERRED_COVER_LANGUAGE) ? 1_000_000 : 0) + (record.year ?? 0);
}

function authorNames(record: BnfRecord): string[] {
  return [...new Set(record.authors.map((author) => clip(author.name, MAX_AUTHOR_LENGTH) ?? ''))]
    .filter((name) => name !== '')
    .sort()
    .slice(0, MAX_AUTHORS);
}

/** The fields that describe the edition itself, not its work. */
function editionFields(record: BnfRecord) {
  return {
    title: clip(record.title, MAX_TITLE_LENGTH) ?? record.title,
    subtitle: clip(record.subtitle, MAX_TITLE_LENGTH),
    publish_year: record.year,
    languages: record.languages,
    isbns: record.isbns.slice(0, MAX_ISBNS_PER_EDITION),
    publisher: clip(record.publisher, MAX_PUBLISHER_LENGTH),
    edition_score: editionScore(record),
  };
}

/**
 * What a record changes in its own document, null when nothing. A value the record no longer
 * gives is kept. The work never changes: copies in libraries point to it. Its authors are only
 * completed when this edition is all the work has.
 */
export function patchOf(record: BnfRecord, doc: BookDoc): BnfPatch | null {
  const patch: BnfPatch = { key: doc.key };
  const fields: Partial<BookDoc> = editionFields(record);
  const authors = authorNames(record);
  if (doc.id.startsWith(BNF_KEY_PREFIX) && doc.editions_count === 1) fields.authors = authors;
  for (const [name, value] of Object.entries(fields)) {
    if (value === null || (Array.isArray(value) && value.length === 0)) continue;
    const field = name as keyof BookDoc;
    if (JSON.stringify(doc[field]) !== JSON.stringify(value))
      Object.assign(patch, { [field]: value });
  }
  if (Object.keys(patch).length === 1) return null;
  return { ...patch, bnf_dump_date: record.modified };
}

/** The Open Library work with this title and one of these authors; the most edited one wins. */
export function matchWork(record: BnfRecord, hits: readonly BookDoc[]): BookDoc | null {
  const title = bnfNorm(record.title);
  const authors = new Set(record.authors.map((a) => bnfNorm(a.name)).filter((name) => name !== ''));
  if (title === '') return null;
  const candidates = hits.filter(
    (hit) =>
      hit.id.startsWith('OL') &&
      bnfNorm(hit.title) === title &&
      hit.authors.some((name) => authors.has(bnfNorm(name))),
  );
  return candidates.sort((a, b) => b.editions_count - a.editions_count)[0] ?? null;
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

export async function planUpdate(
  records: readonly BnfRecord[],
  catalogue: Catalogue,
): Promise<BnfUpdatePlan> {
  const keyOf = (record: BnfRecord) => `${BNF_KEY_PREFIX}${record.ark}`;
  const own = new Map((await catalogue.byKeys(records.map(keyOf))).map((doc) => [doc.key, doc]));
  const patches: BnfPatch[] = [];
  let unchanged = 0;
  for (const record of records) {
    const doc = own.get(keyOf(record));
    if (!doc) continue;
    const patch = patchOf(record, doc);
    if (patch) patches.push(patch);
    else unchanged++;
  }

  const others = records.filter((record) => !own.has(keyOf(record)));
  const taken = new Set(
    (await catalogue.byIsbns([...new Set(others.flatMap((r) => r.isbns))])).flatMap(
      (doc) => doc.isbns,
    ),
  );
  // A reprint has a record of its own with the same ISBN: the most complete and recent stands.
  const ranked = [...others].sort(
    (a, b) =>
      Number(b.authors.length > 0) - Number(a.authors.length > 0) ||
      (b.year ?? 0) - (a.year ?? 0) ||
      a.ark.localeCompare(b.ark),
  );
  const fresh: BnfRecord[] = [];
  for (const record of ranked) {
    if (record.isbns.some((isbn) => taken.has(isbn))) continue;
    for (const isbn of record.isbns) taken.add(isbn);
    fresh.push(record);
  }

  const signed = fresh.filter((record) => record.authors.length > 0);
  const hits = await catalogue.search(
    signed.map((record) => `${record.title} ${record.authors[0]?.name ?? ''}`),
  );
  const matches = new Map<string, BookDoc>();
  signed.forEach((record, i) => {
    const work = matchWork(record, hits[i] ?? []);
    if (work) matches.set(record.ark, work);
  });

  const unmatched = groupBy(
    fresh.filter((record) => !matches.has(record.ark)),
    workIdOfRecord,
  );
  const existing = new Map(
    (await catalogue.byWorks([...unmatched.keys()])).map((doc) => [doc.id, doc]),
  );
  const maxEditions = await catalogue.maxEditions();

  const document = (record: BnfRecord, id: string, work: Partial<BookDoc>): BnfDoc => ({
    ...BookDocSchema.parse({
      ...editionFields(record),
      key: keyOf(record),
      id,
      edition_id: null,
      authors: work.authors ?? [],
      first_publish_year: work.first_publish_year ?? null,
      editions_count: work.editions_count ?? 1,
      cover_id: work.cover_id ?? null,
      popularity: work.popularity ?? 0,
      thema: work.thema ?? [],
      dewey: work.dewey ?? null,
      lcc: work.lcc ?? null,
    }),
    bnf_dump_date: record.modified,
  });
  const additions = fresh.flatMap((record) => {
    const work = matches.get(record.ark);
    return work ? [document(record, work.id, work)] : [];
  });
  for (const [id, editions] of unmatched) {
    const years = editions.flatMap((record) => record.year ?? []);
    const authors = editions.map(authorNames).sort((a, b) => b.length - a.length)[0] ?? [];
    const work = existing.get(id) ?? {
      authors,
      first_publish_year: years.length > 0 ? Math.min(...years) : null,
      editions_count: editions.length,
      popularity:
        Math.round((Math.log(1 + editions.length) / Math.log(1 + maxEditions)) * 10_000) / 10_000,
    };
    for (const record of editions) additions.push(document(record, id, work));
  }
  return {
    additions,
    patches,
    known: others.length - fresh.length,
    unchanged,
    matched: matches.size,
  };
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Reads documents with the admin or backend key, searches with `searchKey`. */
export function meiliCatalogue(config: MeiliConfig, searchKey: string, index: string): Catalogue {
  const documents = createClient(config).index<BookDoc>(index);
  const search = createClient({ ...config, apiKey: searchKey });
  const filtered = async (attribute: 'id' | 'isbns', values: readonly string[]) => {
    const found = await mapPool(chunks(values, LOOKUP_BATCH), async (batch) => {
      const filter = `${attribute} IN [${batch.map((value) => JSON.stringify(value)).join(', ')}]`;
      const results: BookDoc[] = [];
      for (;;) {
        const page = await documents.getDocuments({ filter, limit: 1000, offset: results.length });
        results.push(...page.results);
        if (page.results.length === 0 || results.length >= page.total) return results;
      }
    });
    return found.flat();
  };
  return {
    async byKeys(keys) {
      const found = await mapPool(chunks(keys, LOOKUP_BATCH), async (ids) => {
        const page = await documents.getDocuments({ ids, limit: LOOKUP_BATCH });
        return page.results;
      });
      return found.flat();
    },
    byIsbns: (isbns) => filtered('isbns', isbns),
    byWorks: (ids) => filtered('id', ids),
    async search(queries) {
      const found = await mapPool(
        chunks(queries, SEARCH_BATCH),
        async (batch) => {
          const { results } = await search.multiSearch({
            queries: batch.map((q) => ({
              indexUid: index,
              q,
              distinct: 'id',
              limit: SEARCH_LIMIT,
              matchingStrategy: 'all' as const,
            })),
          });
          return results.map((result) => result.hits as BookDoc[]);
        },
        SEARCH_CONCURRENCY,
      );
      return found.flat();
    },
    async maxEditions() {
      const { hits } = await search
        .index<BookDoc>(index)
        .search('', { sort: ['popularity:desc'], limit: 1 });
      return Math.max(1, hits[0]?.editions_count ?? 1);
    },
  };
}

function printSample(plan: BnfUpdatePlan): void {
  const line = (doc: BnfDoc) =>
    `  ${doc.isbns[0]}  ${doc.title} — ${doc.authors.join(', ') || '(no author)'} (${doc.publisher ?? '?'}, ${doc.publish_year ?? '?'}) → ${doc.id}`;
  for (const doc of plan.additions.slice(0, 10)) console.log(line(doc));
}

export async function bnfUpdate(
  config: MeiliConfig,
  searchKey: string,
  options: BnfUpdateOptions,
): Promise<BnfUpdatePlan> {
  const started = Date.now();
  console.log(`Reading the BnF records changed since ${options.since}`);
  const records = await fetchRecords(options.since, options.fetchFn ?? fetch, options.retryDelayMs);
  console.log(`  ${formatCount(records.length)} have an ISBN`);
  const plan = await planUpdate(records, meiliCatalogue(config, searchKey, options.index));
  console.log(
    `  ${formatCount(plan.additions.length)} new editions (${formatCount(plan.matched)} in an Open Library work), ` +
      `${formatCount(plan.patches.length)} to complete, ${formatCount(plan.unchanged)} unchanged, ` +
      `${formatCount(plan.known)} already in the catalogue`,
  );
  printSample(plan);
  if (options.dryRun) {
    console.log('Dry run: nothing sent');
    return plan;
  }
  const client = createClient(config);
  const index = client.index(options.index);
  const settings = { primaryKey: BOOKS_PRIMARY_KEY };
  for (const documents of chunks(plan.additions, PUSH_BATCH)) {
    const task = await index.addDocuments(documents, settings);
    await waitSucceeded(client, task.taskUid, 'Adding the new editions');
  }
  for (const patches of chunks(plan.patches, PUSH_BATCH)) {
    const task = await index.updateDocuments(patches, settings);
    await waitSucceeded(client, task.taskUid, 'Completing the known editions');
  }
  console.log(`BnF update done in ${formatDuration((Date.now() - started) / 1000)}`);
  return plan;
}
