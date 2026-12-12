/**
 * SQL of the build. Pure strings, so the macros can be unit-tested against an
 * in-memory DuckDB and compared with their TypeScript references.
 */

/** Maximum number of ISBNs kept per work (a handful of works have tens of thousands). */
export const MAX_ISBNS_PER_WORK = 3000;

/**
 * The cover shown for a work is the one of its most recent edition with a cover, editions in
 * this language first (MARC code). A work's own first cover is often its oldest one.
 */
export const PREFERRED_COVER_LANGUAGE = 'fre';

/**
 * Distinct titles of a work's editions kept as a searchable field, most frequent first: a
 * translation is found by its own title (« Harry Potter à l'école des sorciers ») while the
 * work keeps the title Open Library gives it, often in the original language.
 */
export const MAX_EDITION_TITLES = 20;
export const MAX_EDITION_TITLE_LENGTH = 300;

/** Case, spaces and punctuation do not make two titles different. */
const titleKey = (expr: string) =>
  `regexp_replace(lower(${expr}), '[[:space:][:punct:]’‘«»“”–—]+', '', 'g')`;

/** A publisher is "known" from this many editions in the dump (Gallimard, Folio, Penguin…). */
export const KNOWN_PUBLISHER_MIN_EDITIONS = 500;

/**
 * Publishers never treated as known, though frequent: print-on-demand reprints, self-publishing
 * platforms and placeholders. Their covers are often generic or poor scans. Matched against the
 * lowercased publisher name.
 */
export const UNKNOWN_PUBLISHER_PATTERN = [
  'independently published',
  'createspace',
  'lulu',
  'books on demand',
  '^bod\\b',
  'kessinger',
  'forgotten books',
  'nabu',
  'bibliolife',
  'wentworth',
  'hansebooks',
  'legare street',
  'creative media',
  'alpha editions',
  'outlook verlag',
  'fb&c',
  'gale',
  'read books',
  'pinnacle',
  'sagwan',
  'andesite',
  'palala',
  'franklin classics',
  'not identified',
  'unknown',
  '^s\\.? ?n\\.?$',
  '^\\[s\\.? ?n',
  'hachette livre bnf',
  'hachette bnf',
  'generic',
  "scholar's choice",
  'trieste',
  'ulan press',
  'leopold classic',
  'literary licensing',
  'blurb',
  'smashwords',
  'edilivre',
  'publibook',
  'amazon',
  'kindle',
  'chapitre\\.com',
  'thebookedition',
  'librinova',
  'fb editions',
  'adamant media',
  'a\\.n\\.r\\.t',
].join('|');

/** Some records are several MB long (huge tables of contents); the default limit is 2 MB. */
export const MAX_LINE_SIZE = 64 * 1024 * 1024;
/** DuckDB defaults the read buffer to 16 × max_line_size (1 GB here); 2 × is enough. */
const CSV_BUFFER_SIZE = 2 * MAX_LINE_SIZE;

export function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * One dump file as a table: 5 tab-separated columns, no header, no quoting. The JSON
 * column never contains a raw tab or newline (JSON escapes them). Malformed lines are
 * not fatal: they land in `rejectsTable` and are reported. The steps also skip rows whose
 * JSON does not parse (`json_valid`), which would otherwise abort a multi-hour build.
 */
export function dumpReader(file: string, rejectsTable: string): string {
  return `read_csv(${sqlString(file)},
    delim = '\t', quote = '', escape = '', header = false, auto_detect = false,
    columns = {'type': 'VARCHAR', 'key': 'VARCHAR', 'revision': 'VARCHAR', 'last_modified': 'VARCHAR', 'json': 'VARCHAR'},
    max_line_size = ${MAX_LINE_SIZE}, buffer_size = ${CSV_BUFFER_SIZE}, compression = 'gzip',
    store_rejects = true, rejects_table = ${sqlString(rejectsTable)}, rejects_scan = ${sqlString(`${rejectsTable}_scan`)})`;
}

/** What JavaScript's `\s` matches (ASCII and Unicode spaces), plus hyphens: see `normalizeIsbn`. */
const ISBN_SEPARATORS =
  '[\\t\\n\\x{0B}\\f\\r \\x{A0}\\x{1680}\\x{2000}-\\x{200A}\\x{2028}\\x{2029}\\x{202F}\\x{205F}\\x{3000}\\x{FEFF}-]';

const digit = (expr: string, position: number) => `(ascii(substr(${expr}, ${position}, 1)) - 48)`;

function isbn13CheckDigit(first12: string): string {
  const terms = Array.from(
    { length: 12 },
    (_, i) => `${digit(first12, i + 1)} * ${i % 2 === 0 ? 1 : 3}`,
  );
  return `((10 - ((${terms.join(' + ')}) % 10)) % 10)`;
}

const isbn10Sum = Array.from({ length: 10 }, (_, i) =>
  i === 9
    ? `(CASE WHEN substr(c, 10, 1) = 'X' THEN 10 ELSE ${digit('c', 10)} END) * 1`
    : `${digit('c', i + 1)} * ${10 - i}`,
).join(' + ');

/**
 * `ol_isbn13(raw)` reproduces `normalizeIsbn` from `@exlibris/shared` exactly (checked by
 * `sql.test.ts`). `ol_year(text, max_year)` is the smallest 4-digit number of `text` in
 * 1000..max_year: the dumps' dates are free text ("c1998", "November 21, 1998", "1998-2001").
 */
export function macros(maxYear: number): string {
  const prefix = `('978' || substr(c, 1, 9))`;
  return `
CREATE OR REPLACE TEMP MACRO ol_isbn13_compact(c) AS CASE
  WHEN regexp_full_match(c, '97[89][0-9]{10}') THEN
    CASE WHEN ${isbn13CheckDigit('c')} = ${digit('c', 13)} THEN c END
  WHEN regexp_full_match(c, '[0-9]{9}[0-9X]') THEN
    CASE WHEN (${isbn10Sum}) % 11 = 0 THEN ${prefix} || CAST(${isbn13CheckDigit(prefix)} AS VARCHAR) END
END;
CREATE OR REPLACE TEMP MACRO ol_isbn13(raw) AS ol_isbn13_compact(upper(regexp_replace(raw, '${ISBN_SEPARATORS}', '', 'g')));
CREATE OR REPLACE TEMP MACRO ol_year(text, max_year) AS list_min(list_filter(
  list_transform(regexp_extract_all(text, '[0-9]+'), lambda d: CASE WHEN length(d) = 4 THEN CAST(d AS INTEGER) END),
  lambda y: y BETWEEN 1000 AND max_year));
CREATE OR REPLACE TEMP MACRO ol_max_year() AS ${maxYear};
`;
}

/** Number of hash slices the final join is cut into (see the `documents` step). */
export const DOCUMENT_SLICES = 8;

function documentsSliceSql(slice: number): string {
  const inSlice = (column: string) => `hash(${column}) % ${DOCUMENT_SLICES} = ${slice}`;
  return `${slice === 0 ? 'CREATE OR REPLACE TABLE documents AS' : 'INSERT INTO documents'}
SELECT
  w.id, w.title, w.subtitle,
  coalesce(n.authors, []) AS authors,
  coalesce(e.publish_year, w.publish_year) AS first_publish_year,
  coalesce(e.languages, []) AS languages,
  coalesce(e.isbns, []) AS isbns,
  coalesce(e.editions_count, 0) AS editions_count,
  coalesce(e.cover_id, w.cover_id) AS cover_id,
  coalesce(w.subjects, []) AS subjects,
  coalesce(list_filter(e.edition_titles, lambda t: ${titleKey('t')} <> ${titleKey('w.title')}), []) AS edition_titles
FROM (SELECT * FROM works WHERE ${inSlice('id')}) w
LEFT JOIN (SELECT * FROM work_editions WHERE ${inSlice('work_id')}) e ON e.work_id = w.id
LEFT JOIN (SELECT * FROM author_names WHERE ${inSlice('id')}) n ON n.id = w.id
WHERE w.title IS NOT NULL AND regexp_full_match(w.id, 'OL[0-9]+W')`;
}

export interface BuildFiles {
  authors: string;
  works: string;
  editions: string;
  parquet: string;
}

export interface Step {
  name: string;
  /** Dump files the step reads; other steps depend on earlier steps only. */
  reads: (keyof BuildFiles)[];
  dependsOn: string[];
  sql: string;
  /** Rows the step produced, for the log. */
  countSql: string;
}

export function buildSteps(files: BuildFiles): Step[] {
  return [
    {
      name: 'authors',
      reads: ['authors'],
      dependsOn: [],
      sql: `CREATE OR REPLACE TABLE authors AS
SELECT key AS author_key, name FROM (
  SELECT key, nullif(trim(json_extract_string(json, '$.name')), '') AS name
  FROM ${dumpReader(files.authors, 'rejects_authors')}
  WHERE type = '/type/author' AND json_valid(json)
) WHERE name IS NOT NULL`,
      countSql: 'SELECT count(*) FROM authors',
    },
    {
      name: 'works',
      reads: ['works'],
      dependsOn: [],
      // `authors[]` entries are `{"author": {"key": …}}` or, in old records, `{"author": "…"}`.
      sql: `CREATE OR REPLACE TABLE works AS
SELECT
  regexp_extract(key, '^/works/(.+)$', 1) AS id,
  nullif(trim(json_extract_string(json, '$.title')), '') AS title,
  nullif(trim(json_extract_string(json, '$.subtitle')), '') AS subtitle,
  list_transform(json_extract(json, '$.authors[*]'), lambda a: coalesce(
    json_extract_string(a, '$.author.key'),
    CASE WHEN json_type(a, '$.author') = 'VARCHAR' THEN json_extract_string(a, '$.author') END
  )) AS author_keys,
  ol_year(json_extract_string(json, '$.first_publish_date'), ol_max_year()) AS publish_year,
  TRY_CAST(list_filter(TRY_CAST(json_extract(json, '$.covers') AS BIGINT[]), lambda c: c > 0)[1] AS INTEGER) AS cover_id,
  list_filter(list_transform(json_extract_string(json, '$.subjects[*]'), lambda s: trim(s)), lambda s: s <> '')[1:20] AS subjects
FROM ${dumpReader(files.works, 'rejects_works')}
WHERE type = '/type/work' AND json_valid(json)`,
      countSql: 'SELECT count(*) FROM works',
    },
    {
      name: 'editions',
      reads: ['editions'],
      dependsOn: [],
      // Raw ISBNs: normalising them here would slow down the single-threaded gzip scan.
      sql: `CREATE OR REPLACE TABLE editions AS
SELECT
  nullif(regexp_extract(json_extract_string(json, '$.works[0].key'), '^/works/(.+)$', 1), '') AS work_id,
  list_concat(json_extract_string(json, '$.isbn_13[*]'), json_extract_string(json, '$.isbn_10[*]')) AS isbns,
  list_filter(list_distinct(list_transform(
    json_extract_string(json, '$.languages[*].key'), lambda l: regexp_extract(l, '^/languages/(.+)$', 1)
  )), lambda l: l <> '') AS languages,
  ol_year(json_extract_string(json, '$.publish_date'), ol_max_year()) AS publish_year,
  TRY_CAST(list_filter(TRY_CAST(json_extract(json, '$.covers') AS BIGINT[]), lambda c: c > 0)[1] AS INTEGER) AS cover_id,
  nullif(regexp_replace(lower(trim(json_extract_string(json, '$.publishers[0]'))), '[[:punct:][:space:]]+$', ''), '') AS publisher,
  nullif(trim(json_extract_string(json, '$.title')), '') AS title
FROM ${dumpReader(files.editions, 'rejects_editions')}
WHERE type = '/type/edition' AND json_valid(json)`,
      countSql: 'SELECT count(*) FROM editions',
    },
    {
      name: 'work_editions',
      reads: [],
      dependsOn: ['editions'],
      sql: `CREATE OR REPLACE TABLE work_editions AS
WITH
attached AS (SELECT * FROM editions WHERE work_id IS NOT NULL),
counts AS (
  SELECT work_id, CAST(count(*) AS INTEGER) AS editions_count, min(publish_year) AS publish_year
  FROM attached GROUP BY work_id),
isbn_pairs AS (
  SELECT DISTINCT work_id, isbn FROM (SELECT work_id, ol_isbn13(unnest(isbns)) AS isbn FROM attached)
  WHERE isbn IS NOT NULL),
isbn_lists AS (SELECT work_id, list(isbn ORDER BY isbn) AS isbns FROM isbn_pairs GROUP BY work_id),
language_counts AS (
  SELECT work_id, language, count(*) AS n
  FROM (SELECT work_id, unnest(languages) AS language FROM attached) GROUP BY work_id, language),
language_lists AS (
  SELECT work_id, list(language ORDER BY n DESC, language) AS languages FROM language_counts GROUP BY work_id),
title_counts AS (
  SELECT work_id, title, ${titleKey('title')} AS title_key, count(*) AS n
  FROM (SELECT work_id, title[1:${MAX_EDITION_TITLE_LENGTH}] AS title FROM attached WHERE title IS NOT NULL)
  GROUP BY work_id, title),
title_variants AS (
  SELECT work_id, first(title ORDER BY n DESC, title) AS title, sum(n) AS n
  FROM title_counts WHERE title_key <> '' GROUP BY work_id, title_key),
title_lists AS (
  SELECT work_id, list(title ORDER BY n DESC, title)[1:${MAX_EDITION_TITLES}] AS edition_titles
  FROM title_variants GROUP BY work_id),
publisher_counts AS (
  SELECT publisher, count(*) AS n FROM attached WHERE publisher IS NOT NULL GROUP BY publisher),
known_publishers AS (
  SELECT publisher FROM publisher_counts
  WHERE n >= ${KNOWN_PUBLISHER_MIN_EDITIONS} AND NOT regexp_matches(publisher, ${sqlString(UNKNOWN_PUBLISHER_PATTERN)})),
covers AS (
  SELECT work_id, first(cover_id ORDER BY
    list_contains(languages, '${PREFERRED_COVER_LANGUAGE}') DESC,
    known_publishers.publisher IS NOT NULL DESC,
    publish_year DESC NULLS LAST, cover_id DESC
  ) AS cover_id
  FROM attached LEFT JOIN known_publishers USING (publisher)
  WHERE cover_id IS NOT NULL GROUP BY work_id)
SELECT
  work_id, editions_count, publish_year,
  coalesce(isbn_lists.isbns[1:${MAX_ISBNS_PER_WORK}], []) AS isbns,
  coalesce(len(isbn_lists.isbns), 0) AS isbn_total,
  coalesce(language_lists.languages, []) AS languages,
  covers.cover_id,
  coalesce(title_lists.edition_titles, []) AS edition_titles
FROM counts
LEFT JOIN isbn_lists USING (work_id)
LEFT JOIN language_lists USING (work_id)
LEFT JOIN covers USING (work_id)
LEFT JOIN title_lists USING (work_id)`,
      countSql: 'SELECT count(*) FROM work_editions',
    },
    {
      name: 'author_names',
      reads: [],
      dependsOn: ['authors', 'works'],
      sql: `CREATE OR REPLACE TABLE author_names AS
SELECT id, list(name ORDER BY position) AS authors FROM (
  SELECT id, name, min(position) AS position
  FROM (
    SELECT id, unnest(author_keys) AS author_key, unnest(range(1, len(author_keys) + 1)) AS position
    FROM works) work_authors
  JOIN authors USING (author_key) GROUP BY id, name)
GROUP BY id`,
      countSql: 'SELECT count(*) FROM author_names',
    },
    {
      name: 'documents',
      reads: [],
      dependsOn: ['works', 'work_editions', 'author_names'],
      // A hash join whose build side carries list columns does not spill to disk: joined in
      // one statement, 40 M works exhaust the memory limit. Each slice fits easily.
      sql: Array.from({ length: DOCUMENT_SLICES }, (_, slice) => documentsSliceSql(slice)).join(
        ';\n',
      ),
      countSql: 'SELECT count(*) FROM documents',
    },
    {
      name: 'export',
      reads: [],
      dependsOn: ['documents'],
      // Written to a temporary file and renamed by the caller, so a crash never leaves a
      // truncated books.parquet behind. The maximum is a scalar subquery: a window over the
      // whole table would keep every row in memory.
      sql: `COPY (
SELECT *, CASE WHEN (SELECT max(editions_count) FROM documents) = 0 THEN 0.0
  ELSE round(ln(1 + editions_count) / ln(1 + (SELECT max(editions_count) FROM documents)), 4) END AS popularity
FROM documents
ORDER BY editions_count DESC, id
) TO ${sqlString(`${files.parquet}.tmp`)} (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE 100000)`,
      countSql: `SELECT count(*) FROM read_parquet(${sqlString(`${files.parquet}.tmp`)})`,
    },
  ];
}

export function statsSql(parquet: string): string {
  const docs = `read_parquet(${sqlString(parquet)})`;
  return `SELECT
  (SELECT count(*) FROM works) AS work_rows,
  (SELECT count(*) FROM ${docs}) AS documents,
  (SELECT count(*) FROM ${docs} WHERE editions_count > 0) AS documents_with_editions,
  (SELECT count(*) FROM works WHERE title IS NULL) AS works_skipped_without_title,
  (SELECT count(*) FROM works WHERE title IS NOT NULL AND NOT regexp_full_match(id, 'OL[0-9]+W')) AS works_skipped_invalid_id,
  (SELECT count(*) FROM editions) AS edition_rows,
  (SELECT count(*) FROM editions e WHERE work_id IS NULL OR NOT EXISTS (SELECT 1 FROM works w WHERE w.id = e.work_id)) AS editions_without_work,
  (SELECT count(*) FROM work_editions e JOIN works w ON w.id = e.work_id
     WHERE e.isbn_total > ${MAX_ISBNS_PER_WORK} AND w.title IS NOT NULL AND regexp_full_match(w.id, 'OL[0-9]+W')) AS works_isbns_truncated`;
}
