/**
 * SQL of the build. Pure strings, so the macros can be unit-tested against an
 * in-memory DuckDB and compared with their TypeScript references.
 */
import { classificationMacros, themaSql } from './classification.ts';

/** Maximum number of ISBNs kept per work (a handful of works have tens of thousands). */
export const MAX_ISBNS_PER_WORK = 3000;

/**
 * The cover shown for a work is the one of its most recent edition with a cover, editions in
 * this language first (MARC code). A work's own first cover is often its oldest one.
 */
export const PREFERRED_COVER_LANGUAGE = 'fre';

/** ISBNs kept per edition (an edition rarely has more than its ISBN-10 and ISBN-13). */
export const MAX_ISBNS_PER_EDITION = 20;
export const MAX_TITLE_LENGTH = 500;

/**
 * Orders the editions of one work: the search keeps one edition per work (`distinct` on the work
 * id) and this score breaks the tie between editions matching equally well. French editions
 * first, then editions with a cover, then known publishers, then the most recent.
 */
export function editionScoreSql(alias: string): string {
  return `(CAST(list_contains(${alias}.languages, '${PREFERRED_COVER_LANGUAGE}') AS INTEGER) * 1000000
    + CAST(${alias}.cover_id IS NOT NULL AS INTEGER) * 100000
    + CAST(${alias}.known_publisher AS INTEGER) * 10000
    + coalesce(${alias}.publish_year, 0))`;
}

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
${classificationMacros()}`;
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
  coalesce(c.thema, []) AS thema, c.dewey, c.lcc
FROM (SELECT * EXCLUDE (subjects, dewey, lcc) FROM works WHERE ${inSlice('id')}) w
LEFT JOIN (SELECT * FROM work_editions WHERE ${inSlice('work_id')}) e ON e.work_id = w.id
LEFT JOIN (SELECT * FROM author_names WHERE ${inSlice('id')}) n ON n.id = w.id
LEFT JOIN (SELECT * FROM work_classes WHERE ${inSlice('id')}) c ON c.id = w.id
WHERE w.title IS NOT NULL AND regexp_full_match(w.id, 'OL[0-9]+W')`;
}

/**
 * One catalogue document per edition with an ISBN, and one per work that has none: its best
 * edition (`editionScoreSql`), or the work itself when it has no edition at all. Every document
 * carries the work's authors, popularity and id, so the search can keep one hit per work.
 */
function editionDocumentsSliceSql(slice: number): string {
  const inSlice = (column: string) => `hash(${column}) % ${DOCUMENT_SLICES} = ${slice}`;
  return `${slice === 0 ? 'CREATE OR REPLACE TABLE edition_documents AS' : 'INSERT INTO edition_documents'}
WITH
w AS (
  SELECT id, title, subtitle, authors, first_publish_year, editions_count, cover_id, thema, dewey, lcc
  FROM documents WHERE ${inSlice('id')}),
e AS (
  SELECT
    editions.*,
    list_sort(list_filter(list_distinct(list_transform(editions.isbns, lambda i: ol_isbn13(i))), lambda i: i IS NOT NULL))[1:${MAX_ISBNS_PER_EDITION}] AS isbn13s,
    k.publisher IS NOT NULL AS known_publisher
  FROM editions LEFT JOIN known_publishers k USING (publisher)
  WHERE editions.work_id IS NOT NULL AND ${inSlice('editions.work_id')} AND regexp_full_match(editions.id, 'OL[0-9]+M')),
scored AS (SELECT e.*, ${editionScoreSql('e')} AS edition_score FROM e),
isbn_works AS (SELECT DISTINCT work_id FROM scored WHERE len(isbn13s) > 0),
chosen AS (
  SELECT * FROM scored WHERE len(isbn13s) > 0
  UNION ALL BY NAME
  SELECT * EXCLUDE (rn) FROM (
    SELECT s.*, row_number() OVER (PARTITION BY s.work_id ORDER BY s.edition_score DESC, s.id) AS rn
    FROM scored s ANTI JOIN isbn_works USING (work_id))
  WHERE rn = 1)
SELECT
  c.id AS key, w.id, c.id AS edition_id,
  coalesce(c.title, w.title)[1:${MAX_TITLE_LENGTH}] AS title,
  CASE WHEN c.title IS NULL THEN w.subtitle ELSE c.subtitle[1:${MAX_TITLE_LENGTH}] END AS subtitle,
  w.authors, w.first_publish_year, c.publish_year,
  coalesce(c.languages, []) AS languages, c.isbn13s AS isbns, c.publisher_name AS publisher,
  w.editions_count, coalesce(c.cover_id, w.cover_id) AS cover_id, c.edition_score,
  w.thema, w.dewey, w.lcc
FROM chosen c JOIN w ON w.id = c.work_id
UNION ALL BY NAME
SELECT
  w.id AS key, w.id, NULL::VARCHAR AS edition_id, w.title, w.subtitle, w.authors, w.first_publish_year,
  NULL::INTEGER AS publish_year, []::VARCHAR[] AS languages, []::VARCHAR[] AS isbns, NULL::VARCHAR AS publisher,
  w.editions_count, w.cover_id, 0 AS edition_score, w.thema, w.dewey, w.lcc
FROM w ANTI JOIN (SELECT DISTINCT work_id FROM e) x ON x.work_id = w.id`;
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
  list_filter(list_transform(json_extract_string(json, '$.subjects[*]'), lambda s: trim(s)), lambda s: s <> '')[1:20] AS subjects,
  ol_dewey(json_extract_string(json, '$.dewey_number[0]')) AS dewey,
  ol_lcc(json_extract_string(json, '$.lc_classifications[0]')) AS lcc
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
  regexp_extract(key, '^/books/(.+)$', 1) AS id,
  nullif(regexp_extract(json_extract_string(json, '$.works[0].key'), '^/works/(.+)$', 1), '') AS work_id,
  list_concat(json_extract_string(json, '$.isbn_13[*]'), json_extract_string(json, '$.isbn_10[*]')) AS isbns,
  list_filter(list_distinct(list_transform(
    json_extract_string(json, '$.languages[*].key'), lambda l: regexp_extract(l, '^/languages/(.+)$', 1)
  )), lambda l: l <> '') AS languages,
  ol_year(json_extract_string(json, '$.publish_date'), ol_max_year()) AS publish_year,
  TRY_CAST(list_filter(TRY_CAST(json_extract(json, '$.covers') AS BIGINT[]), lambda c: c > 0)[1] AS INTEGER) AS cover_id,
  nullif(regexp_replace(lower(trim(json_extract_string(json, '$.publishers[0]'))), '[[:punct:][:space:]]+$', ''), '') AS publisher,
  nullif(trim(json_extract_string(json, '$.publishers[0]')), '')[1:200] AS publisher_name,
  nullif(trim(json_extract_string(json, '$.title')), '') AS title,
  nullif(trim(json_extract_string(json, '$.subtitle')), '') AS subtitle,
  ol_dewey(json_extract_string(json, '$.dewey_decimal_class[0]')) AS dewey,
  ol_lcc(json_extract_string(json, '$.lc_classifications[0]')) AS lcc
FROM ${dumpReader(files.editions, 'rejects_editions')}
WHERE type = '/type/edition' AND json_valid(json)`,
      countSql: 'SELECT count(*) FROM editions',
    },
    {
      name: 'known_publishers',
      reads: [],
      dependsOn: ['editions'],
      sql: `CREATE OR REPLACE TABLE known_publishers AS
SELECT publisher FROM (
  SELECT publisher, count(*) AS n FROM editions WHERE publisher IS NOT NULL GROUP BY publisher)
WHERE n >= ${KNOWN_PUBLISHER_MIN_EDITIONS} AND NOT regexp_matches(publisher, ${sqlString(UNKNOWN_PUBLISHER_PATTERN)})`,
      countSql: 'SELECT count(*) FROM known_publishers',
    },
    {
      name: 'work_editions',
      reads: [],
      dependsOn: ['editions', 'known_publishers'],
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
  covers.cover_id
FROM counts
LEFT JOIN isbn_lists USING (work_id)
LEFT JOIN language_lists USING (work_id)
LEFT JOIN covers USING (work_id)`,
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
      name: 'work_classes',
      reads: [],
      dependsOn: ['works', 'editions'],
      // The classification is the work's: the Dewey number and the call number its editions
      // carry most often (ties: the smallest), else the work record's own. Works without any
      // signal have no row.
      sql: `CREATE OR REPLACE TABLE work_classes AS
WITH
dewey_counts AS (
  SELECT work_id, dewey, count(*) AS n FROM editions
  WHERE work_id IS NOT NULL AND dewey IS NOT NULL GROUP BY work_id, dewey),
deweys AS (SELECT work_id, first(dewey ORDER BY n DESC, dewey) AS dewey FROM dewey_counts GROUP BY work_id),
lcc_counts AS (
  SELECT work_id, lcc, count(*) AS n FROM editions
  WHERE work_id IS NOT NULL AND lcc IS NOT NULL GROUP BY work_id, lcc),
lccs AS (SELECT work_id, first(lcc ORDER BY n DESC, lcc) AS lcc FROM lcc_counts GROUP BY work_id),
signals AS (
  SELECT
    w.id, coalesce(d.dewey, w.dewey) AS dewey, coalesce(l.lcc, w.lcc) AS lcc,
    thema_subject_codes(w.subjects) AS codes
  FROM works w
  LEFT JOIN deweys d ON d.work_id = w.id
  LEFT JOIN lccs l ON l.work_id = w.id)
SELECT id, dewey, lcc, thema FROM (
${themaSql('(SELECT * FROM signals WHERE dewey IS NOT NULL OR lcc IS NOT NULL OR len(codes) > 0)')})`,
      countSql: 'SELECT count(*) FROM work_classes',
    },
    {
      name: 'documents',
      reads: [],
      dependsOn: ['works', 'work_editions', 'author_names', 'work_classes'],
      // A hash join whose build side carries list columns does not spill to disk: joined in
      // one statement, 40 M works exhaust the memory limit. Each slice fits easily.
      sql: Array.from({ length: DOCUMENT_SLICES }, (_, slice) => documentsSliceSql(slice)).join(
        ';\n',
      ),
      countSql: 'SELECT count(*) FROM documents',
    },
    {
      name: 'edition_documents',
      reads: [],
      dependsOn: ['documents', 'editions', 'known_publishers'],
      sql: Array.from({ length: DOCUMENT_SLICES }, (_, slice) =>
        editionDocumentsSliceSql(slice),
      ).join(';\n'),
      countSql: 'SELECT count(*) FROM edition_documents',
    },
    {
      name: 'export',
      reads: [],
      dependsOn: ['edition_documents'],
      // Written to a temporary file and renamed by the caller, so a crash never leaves a
      // truncated editions.parquet behind. The maximum is a scalar subquery: a window over the
      // whole table would keep every row in memory.
      sql: `COPY (
SELECT *, CASE WHEN (SELECT max(editions_count) FROM documents) = 0 THEN 0.0
  ELSE round(ln(1 + editions_count) / ln(1 + (SELECT max(editions_count) FROM documents)), 4) END AS popularity
FROM edition_documents
ORDER BY editions_count DESC, id, edition_score DESC, key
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
