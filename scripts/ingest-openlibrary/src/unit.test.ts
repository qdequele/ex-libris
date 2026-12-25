import { describe, expect, it } from 'vitest';
import { parseCliArgs } from './args.ts';
import { shouldRunStep, stepSignature } from './build.ts';
import { checkpointKey, pushRange } from './checkpoint.ts';
import { pickDumpDate } from './paths.ts';
import { validateDocument } from './push.ts';
import { UNKNOWN_PUBLISHER_PATTERN } from './sql.ts';
import {
  BOOKS_SETTINGS,
  LIBRARY_SETTINGS_FOR_SETUP,
  EDITION_SCORE_RULE,
  POPULARITY_RULE,
  settingsDiff,
  withPopularityRule,
} from './settings.ts';

describe('parseCliArgs', () => {
  it('prints help without a command or with --help', () => {
    expect(parseCliArgs([])).toEqual({ command: 'help' });
    expect(parseCliArgs(['push', '--help'])).toEqual({ command: 'help' });
    expect(parseCliArgs(['-h'])).toEqual({ command: 'help' });
  });

  it('applies defaults', () => {
    expect(parseCliArgs(['push'])).toEqual({
      command: 'push',
      options: {
        date: 'latest',
        index: 'exlibris_editions',
        limit: null,
        language: null,
        batchSize: 10_000,
        maxPending: 64,
        fields: null,
        skipDownload: false,
        dryRun: false,
        baseline: false,
        full: false,
        allowDeletes: false,
        force: false,
        since: new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10),
        dataDir: null,
        memoryLimit: null,
        threads: null,
      },
    });
  });

  it('reads the first day of bnf-update', () => {
    expect(parseCliArgs(['bnf-update', '--since', '2026-10-26'])).toMatchObject({
      command: 'bnf-update',
      options: { since: '2026-10-26' },
    });
    expect(() => parseCliArgs(['bnf-update', '--since', '26/10/2026'])).toThrow('--since');
    expect(() => parseCliArgs(['bnf-update', '--since', '2026-13-01'])).toThrow('--since');
  });

  it('parses options', () => {
    const parsed = parseCliArgs([
      'push',
      '--index',
      'books_test',
      '--limit',
      '500000',
      '--batch-size=2000',
      '--max-pending',
      '128',
      '--data-dir',
      '/tmp/x',
      '--language',
      'fre',
      '--fields',
      'thema, dewey,lcc,thema',
    ]);
    expect(parsed).toMatchObject({
      command: 'push',
      options: {
        index: 'books_test',
        limit: 500_000,
        batchSize: 2000,
        maxPending: 128,
        dataDir: '/tmp/x',
        language: 'fre',
        fields: ['thema', 'dewey', 'lcc'],
      },
    });
    expect(
      parseCliArgs([
        'build',
        '--force',
        '--date',
        '2026-11-30',
        '--threads',
        '4',
        '--memory-limit',
        '8GB',
      ]),
    ).toMatchObject({
      command: 'build',
      options: { force: true, date: '2026-11-30', threads: 4, memoryLimit: '8GB' },
    });
  });

  it('rejects invalid input', () => {
    expect(() => parseCliArgs(['deploy'])).toThrow(/Unknown command/);
    expect(() => parseCliArgs(['push', '--limit', '0'])).toThrow(/positive integer/);
    expect(() => parseCliArgs(['push', '--limit', '1e3'])).toThrow(/positive integer/);
    expect(() => parseCliArgs(['push', '--nope'])).toThrow();
    expect(() => parseCliArgs(['push', 'extra'])).toThrow(/Unexpected argument/);
    expect(() => parseCliArgs(['push', '--index', 'a/b'])).toThrow(/Invalid --index/);
    expect(() => parseCliArgs(['push', '--language', 'fr'])).toThrow(/Invalid --language/);
    expect(() => parseCliArgs(['push', '--language', "fre'"])).toThrow(/Invalid --language/);
    expect(() => parseCliArgs(['push', '--fields', 'thema,nope'])).toThrow(/Invalid --fields/);
    expect(() => parseCliArgs(['push', '--fields', 'key'])).toThrow(/Invalid --fields/);
    expect(() => parseCliArgs(['refresh', '--baseline', '--full'])).toThrow(/exclude each other/);
  });
});

describe('pickDumpDate', () => {
  const files = [
    'ol_dump_authors_2026-10-31.txt.gz',
    'ol_dump_works_2026-10-31.txt.gz',
    'ol_dump_editions_2026-10-31.txt.gz',
    'ol_dump_authors_2026-11-30.txt.gz',
    'ol_dump_works_2026-11-30.txt.gz',
    'ol_dump_editions_2026-11-30.txt.gz.part',
    'notes.txt',
  ];

  it('picks the latest date available for all three kinds', () => {
    expect(pickDumpDate(files, 'latest')).toBe('2026-10-31');
    expect(pickDumpDate([...files, 'ol_dump_editions_2026-11-30.txt.gz'], 'latest')).toBe(
      '2026-11-30',
    );
  });

  it('honours an explicit date', () => {
    expect(pickDumpDate(files, '2026-10-31')).toBe('2026-10-31');
    expect(pickDumpDate(files, '2026-11-30')).toBeNull();
    expect(pickDumpDate([], 'latest')).toBeNull();
  });
});

describe('build step resume decisions', () => {
  const step = { name: 'works', sql: 'CREATE TABLE works AS …' };
  const file = { size: 100, mtimeMs: 1 };

  it('changes the signature when an input changes', () => {
    const base = stepSignature(step, { works: file }, {}, 'M1');
    expect(stepSignature(step, { works: file }, {}, 'M1')).toBe(base);
    expect(stepSignature(step, { works: { size: 101, mtimeMs: 1 } }, {}, 'M1')).not.toBe(base);
    expect(stepSignature(step, { works: { size: 100, mtimeMs: 2 } }, {}, 'M1')).not.toBe(base);
    expect(
      stepSignature({ ...step, sql: 'CREATE TABLE works AS … v2' }, { works: file }, {}, 'M1'),
    ).not.toBe(base);
    expect(stepSignature(step, { works: file }, { editions: 'abc' }, 'M1')).not.toBe(base);
    expect(stepSignature(step, { works: file }, {}, 'M2')).not.toBe(base);
  });

  it('skips only an existing output with the same signature', () => {
    const run = (o: Partial<Parameters<typeof shouldRunStep>[0]>) =>
      shouldRunStep({
        force: false,
        outputExists: true,
        recordedSignature: 'a',
        signature: 'a',
        ...o,
      });
    expect(run({})).toBe(false);
    expect(run({ force: true })).toBe(true);
    expect(run({ outputExists: false })).toBe(true);
    expect(run({ recordedSignature: null })).toBe(true);
    expect(run({ recordedSignature: 'b' })).toBe(true);
  });
});

describe('push checkpoint', () => {
  it('keys the checkpoint by instance, index and parquet identity', () => {
    const parquet = { size: 10, mtimeMs: 5 };
    const key = checkpointKey('http://localhost:7711/', 'books', parquet);
    expect(key).toBe(checkpointKey('http://localhost:7711', 'books', parquet));
    expect(key).not.toBe(checkpointKey('https://cloud.example', 'books', parquet));
    expect(key).not.toBe(checkpointKey('http://localhost:7711', 'books_test', parquet));
    expect(key).not.toBe(checkpointKey('http://localhost:7711', 'books', { size: 11, mtimeMs: 5 }));
    // Unfiltered keys keep their old form, so existing checkpoints stay valid.
    expect(checkpointKey('http://localhost:7711', 'books', parquet, null)).toBe(key);
    expect(checkpointKey('http://localhost:7711', 'books', parquet, 'fre')).toBe(`${key}|lang:fre`);
    expect(checkpointKey('http://localhost:7711', 'books', parquet, null, ['thema', 'lcc'])).toBe(
      `${key}|fields:thema,lcc`,
    );
  });

  it('validates a partial document against the fields it carries', () => {
    const partial = { key: 'OL1M', thema: ['FB'], dewey: '843.8', lcc: null };
    expect(validateDocument(partial, ['thema', 'dewey', 'lcc'])).toEqual(partial);
    expect(() => validateDocument(partial)).toThrow(/does not match/);
    expect(() => validateDocument({ key: 'OL1M', thema: ['not a code'] }, ['thema'])).toThrow(
      /does not match/,
    );
  });

  it('resumes after the confirmed documents, within the limit', () => {
    expect(pushRange({ pushed: 0, total: 1000, limit: null })).toEqual({ start: 0, end: 1000 });
    expect(pushRange({ pushed: 300, total: 1000, limit: null })).toEqual({ start: 300, end: 1000 });
    expect(pushRange({ pushed: 300, total: 1000, limit: 500 })).toEqual({ start: 300, end: 500 });
    expect(pushRange({ pushed: 800, total: 1000, limit: 500 })).toEqual({ start: 500, end: 500 });
    expect(pushRange({ pushed: 1000, total: 1000, limit: null })).toEqual({
      start: 1000,
      end: 1000,
    });
    expect(pushRange({ pushed: 0, total: 1000, limit: 5000 })).toEqual({ start: 0, end: 1000 });
  });
});

describe('index settings', () => {
  const defaults = [
    'words',
    'typo',
    'proximity',
    'attributeRank',
    'sort',
    'wordPosition',
    'exactness',
  ];

  it('puts popularity then the edition score right after typo, idempotently', () => {
    const once = withPopularityRule(defaults);
    expect(once).toEqual([
      'words',
      'typo',
      POPULARITY_RULE,
      EDITION_SCORE_RULE,
      ...defaults.slice(2),
    ]);
    expect(withPopularityRule(once)).toEqual(once);
    expect(withPopularityRule([...defaults, POPULARITY_RULE])).toEqual(once);
    expect(withPopularityRule(['words', 'popularity:asc', 'exactness'])).toEqual([
      'words',
      POPULARITY_RULE,
      EDITION_SCORE_RULE,
      'exactness',
    ]);
    expect(withPopularityRule(['exactness'])).toEqual([
      POPULARITY_RULE,
      EDITION_SCORE_RULE,
      'exactness',
    ]);
  });

  it('only sends the settings that differ', () => {
    const desired = { ...BOOKS_SETTINGS, rankingRules: withPopularityRule(defaults) };
    const fresh = {
      searchableAttributes: ['*'],
      filterableAttributes: [],
      sortableAttributes: [],
      rankingRules: defaults,
      typoTolerance: { enabled: true, disableOnAttributes: ['isbns'] },
      proximityPrecision: 'byWord' as const,
      facetSearch: true,
    };
    expect(Object.keys(settingsDiff(fresh, desired)).sort()).toEqual([
      'facetSearch',
      'filterableAttributes',
      'proximityPrecision',
      'rankingRules',
      'searchableAttributes',
      'sortableAttributes',
      'typoTolerance',
    ]);
    // Meilisearch returns filterable and sortable attributes sorted.
    const applied = {
      ...desired,
      filterableAttributes: ['id', 'isbns'],
      sortableAttributes: ['popularity'],
      typoTolerance: {
        enabled: true,
        minWordSizeForTypos: { oneTypo: 5 },
        disableOnAttributes: [],
      },
    };
    expect(settingsDiff(applied, desired)).toEqual({});
    expect(
      settingsDiff({ ...applied, searchableAttributes: ['authors', 'title', 'subtitle'] }, desired),
    ).toEqual({
      searchableAttributes: BOOKS_SETTINGS.searchableAttributes,
    });
  });

  it('applies the library settings once', () => {
    const fresh = {
      searchableAttributes: ['*'],
      filterableAttributes: [],
      sortableAttributes: [],
      typoTolerance: { enabled: true, disableOnAttributes: [] },
    };
    expect(Object.keys(settingsDiff(fresh, LIBRARY_SETTINGS_FOR_SETUP)).sort()).toEqual([
      'filterableAttributes',
      'searchableAttributes',
      'sortableAttributes',
      'typoTolerance',
    ]);
    const applied = {
      ...LIBRARY_SETTINGS_FOR_SETUP,
      // Returned sorted by Meilisearch.
      filterableAttributes: [...LIBRARY_SETTINGS_FOR_SETUP.filterableAttributes].sort(),
      sortableAttributes: [...LIBRARY_SETTINGS_FOR_SETUP.sortableAttributes].sort(),
    };
    expect(settingsDiff(applied, LIBRARY_SETTINGS_FOR_SETUP)).toEqual({});
    expect(LIBRARY_SETTINGS_FOR_SETUP.filterableAttributes).toContain('household_id');
  });
});

describe('cover publishers', () => {
  it('never treats print-on-demand or placeholder publishers as known', () => {
    const unknown = new RegExp(UNKNOWN_PUBLISHER_PATTERN);
    for (const name of [
      'independently published',
      'createspace independent publishing platform',
      '[publisher not identified]',
      's.n',
      '[s.n.]',
      'hachette livre bnf',
      'bod',
      'kessinger publishing',
      'fb editions',
      'a.n.r.t, université de lille iii',
    ])
      expect(name).toMatch(unknown);
    for (const name of ['gallimard', 'folio', 'le livre de poche', 'penguin books', 'bodley head'])
      expect(name).not.toMatch(unknown);
  });
});
