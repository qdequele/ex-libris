import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { DuckDBInstance } from '@duckdb/node-api';
import { BookDocSchema, normalizeIsbn } from '@exlibris/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { build, type BuildResult } from './build.ts';
import { resolvePaths, type Paths } from './paths.ts';
import { MAX_ISBNS_PER_EDITION, MAX_ISBNS_PER_WORK, sqlString } from './sql.ts';

const DATE = '2026-11-30';

function line(type: string, key: string, json: Record<string, unknown>): string {
  return [type, key, '1', '2026-01-01T00:00:00', JSON.stringify({ key, ...json })].join('\t');
}

function isbn13(first12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return `${first12}${(10 - (sum % 10)) % 10}`;
}

/** More ISBNs than the cap, for OL4W. */
const manyIsbns = Array.from({ length: MAX_ISBNS_PER_WORK + 5 }, (_, i) =>
  isbn13(`979${String(i).padStart(9, '0')}`),
);
/** Larger than DuckDB's default 2 MB maximum line size. */
const hugeText = 'x'.repeat(3 * 1024 * 1024);

const authors = [
  line('/type/author', '/authors/OL1A', { name: 'Ada Author' }),
  line('/type/author', '/authors/OL2A', { name: ' Bob Writer ' }),
  line('/type/author', '/authors/OL3A', { name: '' }),
  line('/type/redirect', '/authors/OL9A', { location: '/authors/OL1A' }),
];

const works = [
  line('/type/work', '/works/OL1W', {
    title: ' The Book ',
    subtitle: 'A Novel',
    // Both shapes of `authors[]`, an unresolved author and a duplicate.
    authors: [
      { type: { key: '/type/author_role' }, author: { key: '/authors/OL2A' } },
      { author: '/authors/OL1A' },
      { author: { key: '/authors/OL404A' } },
      { author: { key: '/authors/OL3A' } },
      { author: { key: '/authors/OL2A' } },
    ],
    covers: [-1, 555],
    subjects: [' Fiction ', '', 'Science fiction', 'History'],
    first_publish_date: '1950',
  }),
  line('/type/work', '/works/OL2W', {
    title: 'Lonely Work',
    first_publish_date: 'March 1901',
    subjects: Array.from({ length: 25 }, (_, i) => `Subject ${i}`),
  }),
  line('/type/work', '/works/OL3W', { subtitle: 'No title here' }),
  line('/type/work', '/works/OL4W', {
    title: 'Long',
    authors: [{ author: '/authors/OL1A' }],
    description: { type: '/type/text', value: hugeText },
  }),
  // No edition of OL7W is classified: the work record's own numbers are used.
  line('/type/work', '/works/OL7W', {
    title: 'No ISBN',
    authors: [{ author: '/authors/OL1A' }],
    dewey_number: ['944.04'],
    lc_classifications: ['DC148 .S6'],
  }),
  line('/type/redirect', '/works/OL5W', { location: '/works/OL1W' }),
  line('/type/delete', '/works/OL6W', {}),
];

const lang = (code: string) => ({ key: `/languages/${code}` });
const editions = [
  line('/type/edition', '/books/OL1M', {
    works: [{ key: '/works/OL1W' }],
    isbn_13: ['978-0-306-40615-7'],
    isbn_10: ['0306406152'], // the same book as the ISBN-13
    languages: [lang('eng')],
    publish_date: '1998',
    covers: [111],
    title: 'The book',
    dewey_decimal_class: ['813/.54'],
    lc_classifications: ['PS3552.O5 B6 1998'],
  }),
  line('/type/edition', '/books/OL2M', {
    works: [{ key: '/works/OL1W' }],
    isbn_10: ['0-19-852663-6', '123'],
    isbn_13: ['9780306406158'], // bad check digit
    languages: [lang('fre')],
    publish_date: 'c1975',
    covers: [111],
    title: 'Le Livre',
    dewey_decimal_class: ['843/.914'],
  }),
  line('/type/edition', '/books/OL3M', {
    works: [{ key: '/works/OL1W' }],
    languages: [lang('fre'), lang('fre')],
    publish_date: '0999 or 3000',
    title: 'Le Livre',
  }),
  line('/type/edition', '/books/OL4M', {
    works: [{ key: '/works/OL1W' }],
    languages: [lang('fre')],
    publish_date: '1975-1980',
    covers: [222],
    title: 'le livre !',
    dewey_decimal_class: ['843.914 22', '840'],
  }),
  // OL4W has no cover of its own and no dated edition: the highest cover id wins.
  line('/type/edition', '/books/OL5M', {
    works: [{ key: '/works/OL4W' }, { key: '/works/OL1W' }],
    covers: [8],
    isbn_10: [' 0-306-40615-2 '],
    notes: hugeText,
  }),
  line('/type/edition', '/books/OL6M', {
    works: [{ key: '/works/OL4W' }],
    covers: [8, 7],
    dewey_decimal_class: ['[Fic]'],
    lc_classifications: ['IN PROCESS'],
  }),
  line('/type/edition', '/books/OL7M', {
    works: [{ key: '/works/OL4W' }],
    covers: [-1, 7],
    isbn_13: manyIsbns,
  }),
  // OL7W has no edition with an ISBN: its best one stands for it, French before a cover.
  line('/type/edition', '/books/OL11M', {
    works: [{ key: '/works/OL7W' }],
    languages: [lang('eng')],
    covers: [31],
    publish_date: '2001',
    title: 'No ISBN',
  }),
  line('/type/edition', '/books/OL12M', {
    works: [{ key: '/works/OL7W' }],
    languages: [lang('fre')],
    publish_date: '1960',
    title: 'Sans ISBN',
    subtitle: 'Roman',
    publishers: [' Gallimard '],
  }),
  line('/type/edition', '/books/OL8M', { title: 'No work' }),
  line('/type/edition', '/books/OL9M', { works: [{ key: '/works/OL999W' }] }),
  line('/type/redirect', '/books/OL10M', { location: '/books/OL1M' }),
];

let tmp: string;
let paths: Paths;
let first: BuildResult;
let rows: Record<string, unknown>[];

function writeDump(kind: string, lines: string[]) {
  writeFileSync(
    path.join(paths.dumpsDir, `ol_dump_${kind}_${DATE}.txt.gz`),
    gzipSync(`${lines.join('\n')}\n`),
  );
}

beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  tmp = mkdtempSync(path.join(os.tmpdir(), 'ingest-openlibrary-'));
  paths = resolvePaths(tmp);
  mkdirSync(paths.dumpsDir, { recursive: true });
  writeDump('authors', authors);
  writeDump('works', works);
  writeDump('editions', editions);

  first = await build(paths, { date: 'latest', force: false, memoryLimit: '1GB', threads: 2 });
  const instance = await DuckDBInstance.create(':memory:');
  const connection = await instance.connect();
  rows = (
    await connection.runAndReadAll(`SELECT * FROM read_parquet(${sqlString(paths.parquet)})`)
  ).getRowObjectsJS();
  connection.closeSync();
  instance.closeSync();
}, 60_000);

afterAll(() => {
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

describe('build', () => {
  it('writes one document per edition with an ISBN, one per work without, most-edited first', () => {
    const isbnBook = '9780306406157';
    const oxford = normalizeIsbn('0-19-852663-6');
    expect(oxford).toBe('9780198526636');
    const work1 = {
      id: 'OL1W',
      subtitle: null,
      authors: ['Bob Writer', 'Ada Author'],
      first_publish_year: 1975,
      publisher: null,
      editions_count: 4,
      popularity: 1,
      // The Dewey number two of its editions share, not the third's. It only says "fiction",
      // which the subject "Science fiction" makes precise.
      thema: ['FL'],
      dewey: '843.914',
      lcc: 'PS3552',
    };
    const work4 = {
      id: 'OL4W',
      title: 'Long', // the editions have no title of their own
      subtitle: null,
      authors: ['Ada Author'],
      first_publish_year: null,
      publish_year: null,
      languages: [],
      publisher: null,
      editions_count: 3,
      popularity: Math.round((Math.log(4) / Math.log(5)) * 1e4) / 1e4,
      // "[Fic]" is the Library of Congress's mark for children's fiction.
      thema: ['YF'],
      dewey: 'FIC',
      lcc: null,
    };

    expect(rows).toEqual([
      // OL1W: its two editions with an ISBN (OL3M and OL4M have none), the French one first.
      {
        ...work1,
        key: 'OL2M',
        edition_id: 'OL2M',
        title: 'Le Livre',
        publish_year: 1975,
        languages: ['fre'],
        isbns: [oxford], // '123' and the bad check digit dropped
        cover_id: 111,
        edition_score: 1_101_975,
      },
      {
        ...work1,
        key: 'OL1M',
        edition_id: 'OL1M',
        title: 'The book',
        publish_year: 1998,
        languages: ['eng'],
        isbns: [isbnBook], // the ISBN-10 is the same book
        cover_id: 111,
        edition_score: 101_998,
      },
      {
        ...work4,
        key: 'OL5M',
        edition_id: 'OL5M',
        isbns: [isbnBook],
        cover_id: 8,
        edition_score: 100_000,
      },
      {
        ...work4,
        key: 'OL7M',
        edition_id: 'OL7M',
        isbns: [...manyIsbns].sort().slice(0, MAX_ISBNS_PER_EDITION),
        cover_id: 7,
        edition_score: 100_000,
      },
      {
        key: 'OL12M',
        id: 'OL7W',
        edition_id: 'OL12M',
        title: 'Sans ISBN',
        subtitle: 'Roman',
        authors: ['Ada Author'],
        first_publish_year: 1960,
        publish_year: 1960,
        languages: ['fre'],
        isbns: [],
        publisher: 'Gallimard',
        editions_count: 2,
        // No cover of its own: the work's best cover (here the English edition's).
        cover_id: 31,
        edition_score: 1_001_960,
        popularity: Math.round((Math.log(3) / Math.log(5)) * 1e4) / 1e4,
        thema: ['NH'],
        dewey: '944.04',
        lcc: 'DC148',
      },
      // A work without editions stands for itself.
      {
        key: 'OL2W',
        id: 'OL2W',
        edition_id: null,
        title: 'Lonely Work',
        subtitle: null,
        authors: [],
        first_publish_year: 1901,
        publish_year: null,
        languages: [],
        isbns: [],
        publisher: null,
        editions_count: 0,
        cover_id: null,
        edition_score: 0,
        popularity: 0,
        // "Subject 0"… say nothing.
        thema: [],
        dewey: null,
        lcc: null,
      },
    ]);
    for (const row of rows) BookDocSchema.parse(row);
  });

  it('reports the build statistics', () => {
    expect(first.ran).toEqual([
      'authors',
      'works',
      'editions',
      'known_publishers',
      'work_editions',
      'author_names',
      'work_classes',
      'documents',
      'edition_documents',
      'export',
    ]);
    expect(first.stats).toEqual({
      work_rows: 5,
      documents: 6,
      documents_with_editions: 5,
      works_skipped_without_title: 1,
      works_skipped_invalid_id: 0,
      edition_rows: 11,
      editions_without_work: 2,
      works_isbns_truncated: 1,
    });
  });

  it('skips up-to-date steps and rebuilds what depends on a changed dump', async () => {
    const again = await build(paths, {
      date: 'latest',
      force: false,
      memoryLimit: '1GB',
      threads: 2,
    });
    expect(again.ran).toEqual([]);

    writeDump('works', works.slice(0, 2));
    const partial = await build(paths, {
      date: 'latest',
      force: false,
      memoryLimit: '1GB',
      threads: 2,
    });
    expect(partial.ran).toEqual([
      'works',
      'author_names',
      'work_classes',
      'documents',
      'edition_documents',
      'export',
    ]);
    // OL1W's two editions and OL2W.
    expect(partial.stats.documents).toBe(3);

    const forced = await build(paths, {
      date: 'latest',
      force: true,
      memoryLimit: '1GB',
      threads: 2,
    });
    expect(forced.ran).toHaveLength(10);
  }, 60_000);
});
