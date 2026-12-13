/**
 * SQL of the classification: the tables of `thema.ts` (`@exlibris/shared`) as DuckDB macros.
 * `classification.test.ts` checks every macro against its TypeScript reference.
 */
import {
  DEWEY_NUMBER_PATTERN,
  DEWEY_PREFIX_LENGTHS,
  DEWEY_TO_THEMA,
  DEWEY_TOKEN_PATTERN,
  LCC_PATTERN,
  LCC_RANGES,
  LCC_TO_THEMA,
  MAX_THEMA_CODES,
  SUBJECT_PATTERNS,
  SUBJECT_TO_THEMA,
} from '@exlibris/shared';

function quote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** `CASE <expression> WHEN key THEN code … END`: NULL when no key matches. */
function lookup(expression: string, table: Readonly<Record<string, string>>): string {
  const branches = Object.entries(table).map(([key, code]) => `WHEN ${quote(key)} THEN '${code}'`);
  return `CASE ${expression} ${branches.join(' ')} END`;
}

/**
 * - `ol_dewey(raw)` / `ol_lcc(raw)`: `normalizeDewey` / `normalizeLcc`.
 * - `thema_dewey(dewey)`, `thema_lcc(lcc)`, `thema_subject(subject)`: one code or NULL. The subject
 *   is expected lowercased and trimmed.
 * - `thema_subject_codes(subjects)`: the distinct codes of a list of raw subjects, sorted.
 * - `thema_narrative(codes)`, `thema_without_prefixes(codes)`: helpers of `themaSql`.
 *
 * Macros are expanded in place: one that uses its argument twice doubles the expression it is
 * given. Called on columns only, they stay small; `themaSql` chains them through subqueries.
 */
export function classificationMacros(): string {
  const deweyText = `lower(replace(raw, '/', ''))`;
  const lccLetters = `regexp_extract(lcc, '^[A-Z]+')`;
  const lccNumber = `CAST(regexp_extract(lcc, '[0-9]+$') AS INTEGER)`;
  const ranges = LCC_RANGES.map(
    ([letters, from, to, code]) =>
      `WHEN ${lccLetters} = '${letters}' AND ${lccNumber} BETWEEN ${from} AND ${to} THEN '${code}'`,
  );
  const patterns = SUBJECT_PATTERNS.map(
    ([pattern, code]) => `WHEN regexp_matches(subject, ${quote(pattern)}) THEN '${code}'`,
  );
  return `
CREATE OR REPLACE TEMP MACRO ol_dewey(raw) AS CASE
  WHEN regexp_matches(${deweyText}, ${quote(DEWEY_TOKEN_PATTERN)})
    THEN upper(regexp_extract(${deweyText}, ${quote(DEWEY_TOKEN_PATTERN)}, 1))
  ELSE nullif(regexp_extract(${deweyText}, ${quote(DEWEY_NUMBER_PATTERN)}, 1), '')
END;
CREATE OR REPLACE TEMP MACRO ol_lcc(raw) AS nullif(
  regexp_extract(upper(raw), ${quote(LCC_PATTERN)}, 1) || regexp_extract(upper(raw), ${quote(LCC_PATTERN)}, 2), '');
CREATE OR REPLACE TEMP MACRO thema_dewey(dewey) AS coalesce(
  ${DEWEY_PREFIX_LENGTHS.map((length) => lookup(`substr(dewey, 1, ${length})`, DEWEY_TO_THEMA)).join(',\n  ')});
CREATE OR REPLACE TEMP MACRO thema_lcc(lcc) AS CASE
  ${ranges.join('\n  ')}
  ELSE coalesce(
    ${[3, 2, 1].map((length) => lookup(`substr(${lccLetters}, 1, ${length})`, LCC_TO_THEMA)).join(',\n    ')})
END;
CREATE OR REPLACE TEMP MACRO thema_subject(subject) AS coalesce(
  ${lookup('subject', SUBJECT_TO_THEMA)},
  CASE ${patterns.join('\n    ')} END);
CREATE OR REPLACE TEMP MACRO thema_subject_codes(subjects) AS list_sort(list_distinct(list_filter(
  list_transform(coalesce(subjects, []::VARCHAR[]), lambda s: thema_subject(lower(trim(s)))),
  lambda c: c IS NOT NULL)));
CREATE OR REPLACE TEMP MACRO thema_narrative(codes) AS CASE
  WHEN list_contains(codes, 'DS') THEN []::VARCHAR[]
  ELSE list_filter(codes, lambda c: substr(c, 1, 1) IN ('F', 'X') OR c IN ('YB', 'YD', 'YF'))
END;
CREATE OR REPLACE TEMP MACRO thema_without_prefixes(codes) AS list_filter(
  codes, lambda c: len(list_filter(codes, lambda other: other <> c AND starts_with(other, c))) = 0);
`;
}

/**
 * `themaCategories` as a query: `source` (a table name or a parenthesised query) has the columns
 * `dewey`, `lcc` and `codes` (from `thema_subject_codes`); the result has all of its columns plus
 * `thema`. One subquery per step, so each value is computed once.
 */
export function themaSql(source: string): string {
  const steps = [
    `coalesce(thema_dewey(dewey), thema_lcc(lcc)) AS t_class0, thema_narrative(codes) AS t_narrative`,
    `CASE
    WHEN t_class0 IS NOT NULL AND NOT starts_with(t_class0, 'X')
      THEN list_filter(t_narrative, lambda c: NOT starts_with(c, 'X'))
    ELSE t_narrative
  END AS t_stories`,
    `list_filter(t_stories, lambda c: c <> 'FB' OR len(list_filter(t_stories, lambda x: x <> 'FB')) = 0) AS t_genres0`,
    `thema_without_prefixes(t_genres0)[1:${MAX_THEMA_CODES - 1}] AS t_genres`,
    `CASE
    WHEN t_class0 = 'D' AND list_contains(codes, 'DS') THEN 'DS'
    WHEN t_class0 IN ('D', 'FB') AND len(t_genres) > 0 THEN NULL
    ELSE t_class0
  END AS t_class`,
    `CASE
    WHEN t_class IS NULL AND len(t_genres) = 0 THEN codes
    WHEN t_class IS NULL OR list_contains(t_genres, t_class) THEN t_genres
    ELSE list_append(t_genres, t_class)
  END AS t_codes`,
  ];
  const chained = steps.reduce((from, step) => `(SELECT *, ${step} FROM ${from})`, source);
  return `SELECT * EXCLUDE (t_class0, t_narrative, t_stories, t_genres0, t_genres, t_class, t_codes),
  thema_without_prefixes(t_codes)[1:${MAX_THEMA_CODES}] AS thema
FROM ${chained}`;
}
