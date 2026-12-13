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
 * - `thema_pick(dewey, lcc, codes)`: `themaCategories`, from the result of `thema_subject_codes`.
 *   Two macros, so a query computes the codes of the subjects once (in a subquery).
 * - `thema_categories(dewey, lcc, subjects)`: both at once.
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
  const genres = `thema_genres(codes)`;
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
CREATE OR REPLACE TEMP MACRO thema_genres(codes) AS list_filter(
  thema_narrative(codes),
  lambda c: c <> 'FB' OR len(list_filter(thema_narrative(codes), lambda x: x <> 'FB')) = 0
)[1:${MAX_THEMA_CODES - 1}];
CREATE OR REPLACE TEMP MACRO thema_class(dewey, lcc, codes) AS CASE
  WHEN coalesce(thema_dewey(dewey), thema_lcc(lcc)) = 'D' AND list_contains(codes, 'DS') THEN 'DS'
  WHEN coalesce(thema_dewey(dewey), thema_lcc(lcc)) IN ('D', 'FB') AND len(${genres}) > 0 THEN NULL
  ELSE coalesce(thema_dewey(dewey), thema_lcc(lcc))
END;
CREATE OR REPLACE TEMP MACRO thema_pick(dewey, lcc, codes) AS (CASE
  WHEN thema_class(dewey, lcc, codes) IS NULL AND len(${genres}) = 0 THEN codes
  WHEN thema_class(dewey, lcc, codes) IS NULL OR list_contains(${genres}, thema_class(dewey, lcc, codes)) THEN ${genres}
  ELSE list_append(${genres}, thema_class(dewey, lcc, codes))
END)[1:${MAX_THEMA_CODES}];
CREATE OR REPLACE TEMP MACRO thema_categories(dewey, lcc, subjects) AS
  thema_pick(dewey, lcc, thema_subject_codes(subjects));
`;
}
