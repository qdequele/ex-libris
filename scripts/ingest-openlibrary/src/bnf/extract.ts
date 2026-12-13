import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, renameSync, statSync } from 'node:fs';
import { once } from 'node:events';
import path from 'node:path';
import { formatBytes, formatCount, formatDuration } from '../format.ts';

/**
 * The properties the build reads, per dump. Everything else (types, notes, links to Gallica…)
 * is dropped while the archive is read: the editions dump is about 40 GB of N-Triples once
 * decompressed and only a few percent of its lines are useful.
 */
const AUTHOR_NAMES = [
  'http://xmlns.com/foaf/0.1/name',
  'http://www.w3.org/2004/02/skos/core#prefLabel',
] as const;

export const BNF_PREDICATES = {
  editions: [
    'http://purl.org/dc/terms/title',
    'http://data.bnf.fr/ontology/bnf-onto/isbn',
    'http://data.bnf.fr/ontology/bnf-onto/ean',
    'http://data.bnf.fr/ontology/bnf-onto/firstYear',
    'http://rdvocab.info/Elements/publishersName',
    'http://purl.org/dc/terms/language',
  ],
  contributions: ['http://id.loc.gov/vocabulary/relators/aut'],
  persons: AUTHOR_NAMES,
  elementary_persons: AUTHOR_NAMES,
  organizations: AUTHOR_NAMES,
} as const;

/**
 * Keeps the lines of `chunks` whose predicate is one of `predicates`. An N-Triples line is
 * `<subject> <predicate> object .`: the predicate is searched right after the first `> `.
 */
export function createLineFilter(predicates: readonly string[]): {
  push(chunk: Buffer): Buffer[];
  end(): Buffer[];
  lines: number;
  kept: number;
} {
  const needles = predicates.map((predicate) => Buffer.from(`> <${predicate}> `));
  let rest: Buffer = Buffer.alloc(0);
  const state = { lines: 0, kept: 0 };
  const keep = (line: Buffer): boolean => {
    const subjectEnd = line.indexOf('> <');
    if (subjectEnd < 0) return false;
    return needles.some(
      (needle) =>
        subjectEnd + needle.length <= line.length &&
        line.compare(needle, 0, needle.length, subjectEnd, subjectEnd + needle.length) === 0,
    );
  };
  const scan = (data: Buffer, final: boolean): Buffer[] => {
    const out: Buffer[] = [];
    let start = 0;
    for (;;) {
      const end = data.indexOf(10, start);
      if (end < 0) break;
      state.lines++;
      const line = data.subarray(start, end + 1);
      if (keep(line)) {
        state.kept++;
        out.push(line);
      }
      start = end + 1;
    }
    if (final) {
      if (start < data.length) {
        state.lines++;
        const line = Buffer.concat([data.subarray(start), Buffer.from('\n')]);
        if (keep(line)) {
          state.kept++;
          out.push(line);
        }
      }
      rest = Buffer.alloc(0);
    } else {
      // Copied: `data` is a slice of the stream's chunk, reused after this call.
      rest = Buffer.from(data.subarray(start));
    }
    return out;
  };
  return {
    push: (chunk) => scan(rest.length > 0 ? Buffer.concat([rest, chunk]) : chunk, false),
    end: () => scan(rest, true),
    get lines() {
      return state.lines;
    },
    get kept() {
      return state.kept;
    },
  };
}

/**
 * Writes the useful triples of a `.tar.gz` dump to `target`. `tar` decompresses and concatenates
 * the archive's files (tens of thousands of `.nt`); the filter runs here because the system
 * `grep` takes more than ten minutes on macOS. Skipped when `target` is newer than the archive.
 */
export async function extractTriples(
  archive: string,
  target: string,
  predicates: readonly string[],
): Promise<void> {
  const name = path.basename(target);
  if (existsSync(target) && statSync(target).mtimeMs >= statSync(archive).mtimeMs) {
    console.log(`• ${name}: up to date (${formatBytes(statSync(target).size)}), skipped`);
    return;
  }
  console.log(`• ${name}: reading ${path.basename(archive)}…`);
  const started = Date.now();
  const tar = spawn('tar', ['-xzOf', archive], { stdio: ['ignore', 'pipe', 'inherit'] });
  const out = createWriteStream(`${target}.tmp`);
  const filter = createLineFilter(predicates);
  let read = 0;
  let lastLog = Date.now();
  const write = async (lines: Buffer[]) => {
    if (lines.length > 0 && !out.write(Buffer.concat(lines))) await once(out, 'drain');
  };
  for await (const chunk of tar.stdout as AsyncIterable<Buffer>) {
    read += chunk.length;
    await write(filter.push(chunk));
    if (Date.now() - lastLog > 30_000) {
      lastLog = Date.now();
      console.log(
        `  ${name}: ${formatBytes(read)} read, ${formatCount(filter.kept)} of ${formatCount(filter.lines)} triples kept`,
      );
    }
  }
  await write(filter.end());
  const [code] = (await once(tar, 'close')) as [number | null];
  out.end();
  await once(out, 'finish');
  if (code !== 0) throw new Error(`tar -xzOf ${archive} exited with code ${code}`);
  renameSync(`${target}.tmp`, target);
  console.log(
    `• ${name}: ${formatCount(filter.kept)} of ${formatCount(filter.lines)} triples kept (${formatBytes(read)} read) in ${formatDuration((Date.now() - started) / 1000)}`,
  );
}
