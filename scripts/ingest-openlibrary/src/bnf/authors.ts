/**
 * Names of the authors the dumps lack. data.bnf.fr publishes the authors it has a page for; a
 * third of the new editions name an author it has none for. The BnF catalogue's SRU API returns
 * the authority record of any author (UNIMARC), a hundred per request.
 *
 * The names are appended to `data/bnf/catalogue_persons.nt` as triples shaped like the persons
 * dump, which `bnf-build` reads with the others. An interrupted run resumes: an author already in
 * the file, or noted there as unknown to the catalogue, is not asked for again.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { openDuckDb, queryRows } from '../duckdb.ts';
import { formatCount, formatDuration } from '../format.ts';
import type { Paths } from '../paths.ts';

export const BNF_SRU_URL = 'https://catalogue.bnf.fr/api/SRU';
const ARK_URI = 'http://data.bnf.fr/ark:/12148/';
const FOAF_NAME = 'http://xmlns.com/foaf/0.1/name';
// The API takes about 60 ms per record: 100 records at a time, five requests in flight, is
// some 80 authors a second, under one request a second.
const BATCH_SIZE = 100;
const CONCURRENCY = 5;
const ATTEMPTS = 4;

export function bnfCataloguePersonsFile(paths: Paths): string {
  return path.join(paths.bnfDir, 'catalogue_persons.nt');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X'))
      return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    if (entity.startsWith('#')) return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    return ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

/** UNIMARC marks the words ignored when sorting (« Le ») with control characters. */
export function clean(text: string): string {
  return decodeXml(text)
    .replace(/[\u0088\u0089\u0098\u009c]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The name as written on a book, from the heading of a UNIMARC authority record: forename then
 * surname for a person (200 `$b $a`), the name and its subdivisions for an organisation (210), the
 * name of a family (220). Dates and qualifiers are left out.
 */
export function authorityName(record: string): string | null {
  for (const tag of ['200', '210', '220']) {
    const field = new RegExp(
      `<[\\w:]*datafield\\b[^>]*\\btag="${tag}"[^>]*>(.*?)</[\\w:]*datafield>`,
      's',
    ).exec(record);
    if (!field?.[1]) continue;
    const subfields = [
      ...field[1].matchAll(/<[\w:]*subfield\b[^>]*\bcode="(\w)"[^>]*>([^<]*)</g),
    ].map((match) => ({ code: match[1] ?? '', text: clean(match[2] ?? '') }));
    const of = (code: string) =>
      subfields.filter((s) => s.code === code && s.text !== '').map((s) => s.text);
    const name =
      tag === '200'
        ? [of('b')[0], of('a')[0]].filter(Boolean).join(' ')
        : [...of('a'), ...of('b')].join('. ');
    if (name !== '') return name;
  }
  return null;
}

/** ARK name → name, for the authority records of an SRU response (`recordSchema=unimarcxchange`). */
export function parseAuthorityRecords(xml: string): Map<string, string> {
  const names = new Map<string, string>();
  for (const match of xml.matchAll(
    /<[\w:]*record\b[^>]*\bid="ark:\/12148\/(cb[0-9a-z]+)"[^>]*>(.*?)<\/[\w:]*record>/gs,
  )) {
    const name = authorityName(match[2] ?? '');
    if (match[1] && name) names.set(match[1], name);
  }
  return names;
}

/** `cb16961272f` → `16961272`: the record number, between `cb` and the check character. */
export function recordNumber(ark: string): string {
  return ark.slice(2, -1);
}

export function sruUrl(arks: readonly string[]): string {
  const params = new URLSearchParams({
    version: '1.2',
    operation: 'searchRetrieve',
    query: `aut.recordid any "${arks.map(recordNumber).join(' ')}"`,
    recordSchema: 'unimarcxchange',
    maximumRecords: String(arks.length),
  });
  return `${BNF_SRU_URL}?${params.toString()}`;
}

/** One line of the cache: a `foaf:name` triple, as in the persons dump. */
export function nameTriple(ark: string, name: string): string {
  const literal = name.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return `<${ARK_URI}${ark}#about> <${FOAF_NAME}> "${literal}" .`;
}

const UNKNOWN = /^# unknown (cb[0-9a-z]+)$/;
const NAMED = /^<http:\/\/data\.bnf\.fr\/ark:\/12148\/(cb[0-9a-z]+)#about> /;

/** The authors the cache already answers for, named or unknown to the catalogue. */
export function cachedArks(file: string): Set<string> {
  const arks = new Set<string>();
  if (!existsSync(file)) return arks;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const ark = (NAMED.exec(line) ?? UNKNOWN.exec(line))?.[1];
    if (ark) arks.add(ark);
  }
  return arks;
}

async function fetchNames(
  arks: readonly string[],
  fetchFn: typeof fetch,
): Promise<Map<string, string>> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const response = await fetchFn(sruUrl(arks), {
        headers: { 'User-Agent': 'catalogue-ingest/1.0' },
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const xml = await response.text();
      if (!xml.includes('numberOfRecords')) throw new Error('not an SRU response');
      return parseAuthorityRecords(xml);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
  throw new Error(
    `BnF catalogue API: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

export interface BnfAuthorsOptions {
  fetchFn?: typeof fetch;
  /** The authors to name; default: those of the new editions the last `bnf-build` found no name for. */
  arks?: readonly string[];
}

export interface BnfAuthorsStats {
  asked: number;
  named: number;
  unknown: number;
}

async function missingArks(paths: Paths): Promise<string[]> {
  if (!existsSync(paths.bnfDatabase))
    throw new Error(`${paths.bnfDatabase} not found: run \`pnpm ingest bnf-build\` first`);
  const db = await openDuckDb(paths.bnfDatabase, {
    memoryLimit: null,
    threads: null,
    tempDirectory: paths.tmpDir,
  });
  try {
    const rows = await queryRows(
      db.connection,
      `SELECT DISTINCT c.author_ark AS ark FROM bnf_contributions c
       SEMI JOIN bnf_new n USING (ark) ANTI JOIN bnf_persons p ON p.ark = c.author_ark ORDER BY 1`,
    );
    return rows.map((row) => String(row.ark));
  } finally {
    db.close();
  }
}

export async function bnfAuthors(
  paths: Paths,
  options: BnfAuthorsOptions = {},
): Promise<BnfAuthorsStats> {
  const file = bnfCataloguePersonsFile(paths);
  const known = cachedArks(file);
  const arks = (options.arks ?? (await missingArks(paths))).filter((ark) => !known.has(ark));
  console.log(
    `${formatCount(arks.length)} authors to ask the BnF catalogue for (${formatCount(known.size)} already in ${file})`,
  );
  const fetchFn = options.fetchFn ?? fetch;
  const stats: BnfAuthorsStats = { asked: 0, named: 0, unknown: 0 };
  const started = Date.now();
  const batches: string[][] = [];
  for (let i = 0; i < arks.length; i += BATCH_SIZE) batches.push(arks.slice(i, i + BATCH_SIZE));
  let next = 0;
  const worker = async () => {
    for (let index = next++; index < batches.length; index = next++) {
      const batch = batches[index] ?? [];
      const names = await fetchNames(batch, fetchFn);
      // One append per batch: a batch is in the file whole, or asked for again.
      appendFileSync(
        file,
        `${batch.map((ark) => (names.has(ark) ? nameTriple(ark, names.get(ark) ?? '') : `# unknown ${ark}`)).join('\n')}\n`,
      );
      stats.asked += batch.length;
      stats.named += batch.filter((ark) => names.has(ark)).length;
      stats.unknown += batch.filter((ark) => !names.has(ark)).length;
      if ((index + 1) % 100 === 0 || index + 1 === batches.length)
        console.log(
          `• ${formatCount(stats.asked)} / ${formatCount(arks.length)} asked, ${formatCount(stats.named)} named, ${formatDuration((Date.now() - started) / 1000)}`,
        );
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  console.log(
    `Done: ${formatCount(stats.named)} names, ${formatCount(stats.unknown)} authors unknown to the catalogue`,
  );
  return stats;
}
