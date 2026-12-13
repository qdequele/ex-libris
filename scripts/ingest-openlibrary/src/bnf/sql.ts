/**
 * SQL of the BnF build. The data.bnf.fr dumps describe an edition in three places:
 *
 * - the manifestation `<…/cb123#about>`: title, publisher, year, ISBN and EAN;
 * - its expression `<…/cb123#Expression>`: languages, and in the contributions dump its authors
 *   (`relators/aut` → `<…/cb456#about>`);
 * - the persons and organisations dumps: `<…/cb456#about> foaf:name "Victor Hugo"`, or only
 *   `<…/cb456> skos:prefLabel "Victor Hugo (1802-1885)"@fr`.
 *
 * Open Library has no BnF identifier: a BnF edition is attached to an Open Library work when one
 * of its authors and its title are those of a catalogue document of that work. The others get a
 * work of their own (`WORK_ID_REGEX` in packages/shared): the editions with the same title and
 * author share it.
 */
import {
  MAX_ISBNS_PER_EDITION,
  MAX_TITLE_LENGTH,
  PREFERRED_COVER_LANGUAGE,
  sqlString,
} from '../sql.ts';

/** Document key of a BnF edition: `BNF` + the ARK name of its record (`cb34567890x`). */
export const BNF_KEY_PREFIX = 'BNF';

/** Authors kept on a work, and the length of each name. */
const MAX_AUTHORS = 20;
const MAX_AUTHOR_LENGTH = 200;

/** One line per row: the unit separator never occurs in the dumps, so the line is one column. */
function linesReader(file: string): string {
  return `read_csv(${sqlString(file)},
    delim = '\u001f', quote = '', escape = '', header = false, auto_detect = false,
    columns = {'line': 'VARCHAR'}, max_line_size = 4194304, ignore_errors = true)`;
}

const TRIPLE = String.raw`^<http://data\.bnf\.fr/ark:/12148/(cb[0-9a-z]+)(#[A-Za-z:]*)?> <[^>]*[/#]([^/#>]+)> (.*) \.\s*$`;

/** `ark`, `suffix` (`#about`, `#Expression` or empty), `pred` (last segment) and raw `obj`. */
function triples(file: string): string {
  return `(SELECT t.ark, t.suffix, t.pred, t.obj FROM (
    SELECT regexp_extract(line, ${sqlString(TRIPLE)}, ['ark', 'suffix', 'pred', 'obj']) AS t
    FROM ${linesReader(file)}) WHERE t.ark <> '')`;
}

/**
 * `bnf_literal(obj)`: the text of an N-Triples literal (`"…"`, `"…"@fr`, `"…"^^<type>`), NULL
 * for a URI. `bnf_norm(text)`: lowercase letters and digits without accents, single spaces; what
 * titles and author names are compared on. `bnf_title(text)`: the title without the statement of
 * responsibility some records carry after ` / `. `bnf_key(text)`: `bnf_norm`, or the lowercased
 * text when nothing is left of it (a title in another script). `bnf_work_id(kind, a, b)`: the id of
 * a work only the BnF describes, from what identifies it (its normalised title and the ARK name of
 * its author); the same title and author give the same id at every build.
 */
export const BNF_MACROS = String.raw`
CREATE OR REPLACE TEMP MACRO bnf_literal(obj) AS nullif(trim(
  replace(replace(replace(replace(
    regexp_extract(obj, '^"(.*)"(@[A-Za-z0-9-]+|\^\^<[^>]*>)?$', 1),
    '\"', '"'), '\n', ' '), '\t', ' '), '\\', '\')), '');
CREATE OR REPLACE TEMP MACRO bnf_norm(s) AS trim(regexp_replace(
  strip_accents(replace(replace(lower(s), 'œ', 'oe'), 'æ', 'ae')), '[^a-z0-9]+', ' ', 'g'));
CREATE OR REPLACE TEMP MACRO bnf_title(s) AS trim(regexp_replace(s, '\s+/\s.*$', ''));
CREATE OR REPLACE TEMP MACRO bnf_key(s) AS coalesce(nullif(bnf_norm(s), ''), lower(trim(s)));
CREATE OR REPLACE TEMP MACRO bnf_work_id(kind, a, b) AS
  'BNF' || md5(kind || chr(31) || a || chr(31) || b)[1:16] || 'W';
`;

export interface BnfFiles {
  /** Filtered triples (see `extract.ts`). */
  editions: string;
  contributions: string;
  /** Persons, elementary persons and organisations. */
  authors: string[];
  /** The Open Library catalogue, `editions.parquet`. */
  catalogue: string;
  /** Output: documents to push. */
  parquet: string;
}

export interface BnfStep {
  name: string;
  sql: string;
  countSql: string;
}

export function bnfSteps(files: BnfFiles): BnfStep[] {
  const catalogue = `read_parquet(${sqlString(files.catalogue)})`;
  return [
    {
      name: 'bnf_persons',
      // The name as written on a book; else the catalogue's heading without its dates.
      sql: `CREATE OR REPLACE TABLE bnf_persons AS
SELECT ark, coalesce(
  min(bnf_literal(obj)) FILTER (suffix = '#about' AND pred = 'name'),
  min(nullif(trim(regexp_replace(bnf_literal(obj), '\\s*\\([^()]*\\)$', '')), ''))
    FILTER (suffix = '' AND pred = 'prefLabel')) AS name
FROM (${files.authors.map((file) => `SELECT * FROM ${triples(file)}`).join(' UNION ALL ')})
GROUP BY ark HAVING name IS NOT NULL`,
      countSql: 'SELECT count(*) FROM bnf_persons',
    },
    {
      name: 'bnf_contributions',
      sql: `CREATE OR REPLACE TABLE bnf_contributions AS
SELECT DISTINCT ark, regexp_extract(obj, '/(cb[0-9a-z]+)#about>$', 1) AS author_ark
FROM ${triples(files.contributions)}
WHERE suffix = '#Expression' AND pred = 'aut' AND regexp_matches(obj, '/cb[0-9a-z]+#about>$')`,
      countSql: 'SELECT count(*) FROM bnf_contributions',
    },
    {
      name: 'bnf_edition_triples',
      sql: `CREATE OR REPLACE TABLE bnf_edition_triples AS SELECT * FROM ${triples(files.editions)}`,
      countSql: 'SELECT count(*) FROM bnf_edition_triples',
    },
    {
      // Hyphenated ISBN-10 and ISBN-13, and EAN (kept when they are ISBN: 978 or 979).
      name: 'bnf_isbns',
      sql: `CREATE OR REPLACE TABLE bnf_isbns AS
SELECT DISTINCT ark, isbn FROM (
  SELECT ark, ol_isbn13(bnf_literal(obj)) AS isbn FROM bnf_edition_triples
  WHERE suffix = '#about' AND pred IN ('isbn', 'ean'))
WHERE isbn IS NOT NULL`,
      countSql: 'SELECT count(*) FROM bnf_isbns',
    },
    {
      name: 'bnf_editions',
      sql: `CREATE OR REPLACE TABLE bnf_editions AS
WITH
isbn_lists AS (
  SELECT ark, list(isbn ORDER BY isbn)[1:${MAX_ISBNS_PER_EDITION}] AS isbns FROM bnf_isbns GROUP BY ark),
fields AS (
  SELECT ark,
    min(bnf_literal(obj)) FILTER (pred = 'title') AS full_title,
    min(bnf_literal(obj)) FILTER (pred = 'publishersName') AS publisher,
    min(TRY_CAST(bnf_literal(obj) AS INTEGER)) FILTER (pred = 'firstYear') AS year
  FROM bnf_edition_triples SEMI JOIN isbn_lists USING (ark)
  WHERE suffix = '#about' GROUP BY ark),
languages AS (
  SELECT ark, list(DISTINCT language ORDER BY language) AS languages FROM (
    SELECT ark, regexp_extract(obj, 'iso639-2/([a-z]{3})>$', 1) AS language
    FROM bnf_edition_triples SEMI JOIN isbn_lists USING (ark)
    WHERE suffix = '#Expression' AND pred = 'language')
  WHERE language <> '' GROUP BY ark),
authors AS (
  -- An author counts even when the dumps do not give the name: author_ark identifies the work.
  SELECT c.ark, min(c.author_ark) AS author_ark,
    list(DISTINCT p.name ORDER BY p.name) FILTER (p.name IS NOT NULL) AS authors
  FROM bnf_contributions c SEMI JOIN isbn_lists USING (ark)
  LEFT JOIN bnf_persons p ON p.ark = c.author_ark GROUP BY c.ark)
SELECT
  f.ark,
  nullif(trim(split_part(bnf_title(f.full_title), ' : ', 1)), '') AS title,
  nullif(trim(substr(bnf_title(f.full_title), nullif(strpos(bnf_title(f.full_title), ' : '), 0) + 3)), '') AS subtitle,
  coalesce(a.authors, []) AS authors,
  a.author_ark,
  f.publisher,
  CASE WHEN f.year BETWEEN 1000 AND ol_max_year() THEN f.year END AS year,
  coalesce(l.languages, []) AS languages,
  i.isbns
FROM fields f JOIN isbn_lists i USING (ark)
LEFT JOIN languages l USING (ark) LEFT JOIN authors a USING (ark)
WHERE nullif(trim(split_part(bnf_title(f.full_title), ' : ', 1)), '') IS NOT NULL`,
      countSql: 'SELECT count(*) FROM bnf_editions',
    },
    {
      // An edition with one ISBN already in the catalogue is known, whatever its other ISBNs.
      name: 'bnf_known',
      sql: `CREATE OR REPLACE TABLE bnf_known AS
SELECT DISTINCT b.ark FROM bnf_isbns b
JOIN (SELECT DISTINCT unnest(isbns) AS isbn FROM ${catalogue}) k USING (isbn)`,
      countSql: 'SELECT count(*) FROM bnf_known',
    },
    {
      // The BnF describes a reprint in a record of its own, with the same ISBN: one is enough.
      name: 'bnf_new',
      sql: `CREATE OR REPLACE TABLE bnf_new AS
SELECT * EXCLUDE (rn) FROM (
  SELECT e.*, row_number() OVER (PARTITION BY e.isbns ORDER BY e.year DESC NULLS LAST, e.ark) AS rn
  FROM bnf_editions e ANTI JOIN bnf_known USING (ark))
WHERE rn = 1`,
      countSql: 'SELECT count(*) FROM bnf_new',
    },
    {
      // Same normalised title and one same normalised author; the most-edited work wins.
      name: 'bnf_matches',
      sql: `CREATE OR REPLACE TABLE bnf_matches AS
WITH
bnf_keys AS (
  SELECT DISTINCT ark, bnf_norm(title) AS t, bnf_norm(author) AS a
  FROM (SELECT ark, title, unnest(authors) AS author FROM bnf_new)
  WHERE bnf_norm(title) <> '' AND bnf_norm(author) <> ''),
ol_keys AS (
  SELECT id, editions_count, bnf_norm(title) AS t, bnf_norm(author) AS a
  FROM (SELECT id, editions_count, title, unnest(authors) AS author FROM ${catalogue}))
SELECT k.ark, arg_max(o.id, (o.editions_count, o.id)) AS id
FROM bnf_keys k JOIN ol_keys o USING (t, a) GROUP BY k.ark`,
      countSql: 'SELECT count(*) FROM bnf_matches',
    },
    {
      // What every document of an Open Library work shares (categories included), and the cover
      // of its best edition.
      name: 'ol_works',
      sql: `CREATE OR REPLACE TABLE ol_works AS
SELECT
  id, any_value(authors) AS authors, any_value(first_publish_year) AS first_publish_year,
  any_value(editions_count) AS editions_count, any_value(popularity) AS popularity,
  any_value(thema) AS thema, any_value(dewey) AS dewey, any_value(lcc) AS lcc,
  arg_max(cover_id, (edition_score, cover_id)) FILTER (cover_id IS NOT NULL) AS cover_id
FROM ${catalogue} SEMI JOIN (SELECT DISTINCT id FROM bnf_matches) m USING (id) GROUP BY id`,
      countSql: 'SELECT count(*) FROM ol_works',
    },
    {
      // The other editions. Those with the same title and author are one work. The author is
      // the BnF's record of the person (the smallest ARK name when there are several), not the
      // name: the id holds when a name is corrected or found later. Without an author, the
      // publisher stands in: the yearly editions of a guide are one work. With neither, the
      // edition is a work alone.
      name: 'bnf_unmatched',
      sql: `CREATE OR REPLACE TABLE bnf_unmatched AS
SELECT * EXCLUDE (t, p), CASE
    WHEN author_ark IS NOT NULL THEN bnf_work_id('a', t, author_ark)
    WHEN p IS NOT NULL THEN bnf_work_id('p', t, p)
    ELSE bnf_work_id('k', ark, '') END AS id
FROM (
  SELECT n.*, bnf_key(n.title) AS t, nullif(bnf_key(n.publisher), '') AS p
  FROM bnf_new n ANTI JOIN bnf_matches USING (ark))`,
      countSql: 'SELECT count(*) FROM bnf_unmatched',
    },
    {
      // What every document of a BnF work shares: the fullest list of authors, the first year.
      name: 'bnf_works',
      sql: `CREATE OR REPLACE TABLE bnf_works AS
SELECT id,
  arg_max(authors, (len(authors), ark)) AS authors,
  min(year) AS first_publish_year,
  CAST(count(*) AS INTEGER) AS editions_count
FROM bnf_unmatched GROUP BY id`,
      countSql: 'SELECT count(*) FROM bnf_works',
    },
    {
      // Same columns as editions.parquet. A BnF edition has no cover of its own: in an Open
      // Library work it ranks after the editions that have one, in the same language, and takes
      // the work's categories. A BnF work has the popularity an Open Library work with as many
      // editions has, and no category: the dumps carry no Dewey, only RAMEAU subjects.
      name: 'export',
      sql: `COPY (
SELECT * FROM (
  SELECT
    ${sqlString(BNF_KEY_PREFIX)} || n.ark AS key, w.id, NULL::VARCHAR AS edition_id,
    n.title[1:${MAX_TITLE_LENGTH}] AS title, n.subtitle[1:${MAX_TITLE_LENGTH}] AS subtitle,
    w.authors, w.first_publish_year, n.year AS publish_year, n.languages, n.isbns,
    n.publisher[1:200] AS publisher, w.editions_count, w.cover_id,
    CAST(CAST(list_contains(n.languages, '${PREFERRED_COVER_LANGUAGE}') AS INTEGER) * 1000000
    + coalesce(n.year, 0) AS INTEGER) AS edition_score,
    w.popularity, coalesce(w.thema, []::VARCHAR[]) AS thema, w.dewey, w.lcc
  FROM bnf_new n JOIN bnf_matches m USING (ark) JOIN ol_works w ON w.id = m.id
  UNION ALL
  SELECT
    ${sqlString(BNF_KEY_PREFIX)} || n.ark, w.id, NULL,
    n.title[1:${MAX_TITLE_LENGTH}], n.subtitle[1:${MAX_TITLE_LENGTH}],
    [x[1:${MAX_AUTHOR_LENGTH}] FOR x IN w.authors][1:${MAX_AUTHORS}], w.first_publish_year, n.year,
    n.languages, n.isbns, n.publisher[1:200], w.editions_count, NULL,
    CAST(CAST(list_contains(n.languages, '${PREFERRED_COVER_LANGUAGE}') AS INTEGER) * 1000000
    + coalesce(n.year, 0) AS INTEGER),
    round(ln(1 + w.editions_count) / ln(1 + (SELECT max(editions_count) FROM ${catalogue})), 4),
    []::VARCHAR[], NULL, NULL
  FROM bnf_unmatched n JOIN bnf_works w USING (id))
ORDER BY editions_count DESC, id, key
) TO ${sqlString(`${files.parquet}.tmp`)} (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE 100000)`,
      countSql: `SELECT count(*) FROM read_parquet(${sqlString(`${files.parquet}.tmp`)})`,
    },
  ];
}

export function bnfStatsSql(files: BnfFiles): string {
  const matched = `(SELECT * FROM read_parquet(${sqlString(files.parquet)}) WHERE id LIKE 'OL%')`;
  return `SELECT
  (SELECT count(DISTINCT ark) FROM bnf_isbns) AS records_with_isbn,
  (SELECT count(DISTINCT isbn) FROM bnf_isbns) AS isbns,
  (SELECT count(*) FROM bnf_known) AS records_known,
  (SELECT count(*) FROM bnf_new) AS editions_new,
  (SELECT count(*) FROM ${matched}) AS editions_matched,
  (SELECT count(DISTINCT id) FROM ${matched}) AS works_matched,
  (SELECT coalesce(sum(len(isbns)), 0) FROM ${matched}) AS isbns_matched,
  (SELECT count(*) FROM bnf_unmatched) AS editions_bnf_works,
  (SELECT count(*) FROM bnf_works) AS works_bnf,
  (SELECT count(*) FROM bnf_unmatched WHERE len(authors) = 0) AS editions_without_author,
  (SELECT coalesce(sum(len(isbns)), 0) FROM bnf_unmatched) AS isbns_bnf_works`;
}
