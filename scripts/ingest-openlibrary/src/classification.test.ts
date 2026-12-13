import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import {
  DEWEY_TO_THEMA,
  isThemaCode,
  LCC_RANGES,
  LCC_TO_THEMA,
  normalizeDewey,
  normalizeLcc,
  SUBJECT_PATTERNS,
  SUBJECT_TO_THEMA,
  themaCategories,
  themaFromDewey,
  themaFromLcc,
  themaFromSubject,
} from '@exlibris/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classificationMacros, themaSql } from './classification.ts';
import { sqlString } from './sql.ts';

let instance: DuckDBInstance;
let connection: DuckDBConnection;

beforeAll(async () => {
  instance = await DuckDBInstance.create(':memory:');
  connection = await instance.connect();
  await connection.run(classificationMacros());
});

afterAll(() => {
  connection.closeSync();
  instance.closeSync();
});

const literal = (value: string | null) => (value === null ? 'NULL::VARCHAR' : sqlString(value));

async function mapSql(expression: string, inputs: readonly (string | null)[]): Promise<unknown[]> {
  const values = inputs.map((input, i) => `(${literal(input)}, ${i})`);
  const reader = await connection.runAndReadAll(
    `SELECT ${expression} FROM (VALUES ${values.join(', ')}) AS t(x, i) ORDER BY i`,
  );
  return reader.getRowsJS().map((row) => row[0]);
}

const RAW_DEWEYS = [
  '843.914',
  '843/.914',
  '813/.54',
  '[Fic]',
  '[E]',
  'Fic',
  ' E ',
  '823 s',
  '823.914 22',
  'j843',
  '944.04',
  '741.5/944',
  '398.2',
  '004.6',
  '1984',
  '12',
  '8430.5',
  'B',
  '',
  null,
];

const RAW_LCCS = [
  'PQ2603.O825 E8 1957',
  'pz7.r79835 Har 1998',
  'PZ3 .H87',
  'PN6747.G6 A7',
  'PN1995.9',
  'QA76.73',
  'QA300',
  'KJV444',
  'MLCS 86/1234',
  'IN PROCESS',
  ' D 804',
  'Z1003',
  '',
  null,
];

const SUBJECTS = [
  ...Object.keys(SUBJECT_TO_THEMA),
  'fiction, mystery & detective, general',
  'fiction, thrillers, general',
  'fiction, historical, general',
  'fiction, war & military',
  'fiction, general',
  'comics & graphic novels, manga, general',
  'comics & graphic novels, general',
  'france, fiction',
  'american fiction',
  'juvenile fiction, animals',
  'animals, juvenile literature',
  'english poetry',
  'french language',
  'large type books',
  'in library',
  "o'brien family, fiction",
  '',
];

describe('classification macros', () => {
  it('every table only holds Thema codes', () => {
    const codes = [
      ...Object.values(DEWEY_TO_THEMA),
      ...Object.values(LCC_TO_THEMA),
      ...Object.values(SUBJECT_TO_THEMA),
      ...LCC_RANGES.map((range) => range[3]),
      ...SUBJECT_PATTERNS.map((rule) => rule[1]),
    ];
    expect(codes.filter((code) => !isThemaCode(code))).toEqual([]);
  });

  it('ol_dewey is normalizeDewey', async () => {
    expect(await mapSql('ol_dewey(x)', RAW_DEWEYS)).toEqual(RAW_DEWEYS.map(normalizeDewey));
    expect(RAW_DEWEYS.map(normalizeDewey).slice(0, 6)).toEqual([
      '843.914',
      '843.914',
      '813.54',
      'FIC',
      'E',
      'FIC',
    ]);
  });

  it('ol_lcc is normalizeLcc', async () => {
    expect(await mapSql('ol_lcc(x)', RAW_LCCS)).toEqual(RAW_LCCS.map(normalizeLcc));
    expect(normalizeLcc('PQ2603.O825 E8 1957')).toBe('PQ2603');
    expect(normalizeLcc('MLCS 86/1234')).toBeNull();
  });

  it('thema_dewey is themaFromDewey', async () => {
    const deweys = [
      ...Array.from({ length: 1000 }, (_, i) => String(i).padStart(3, '0')),
      '398.2',
      '398.21',
      '741.5944',
      '741.6',
      '741.5952',
      '741.59493',
      '741.5973',
      '741.59',
      '930.1',
      'FIC',
      'E',
      null,
    ];
    const expected = deweys.map(themaFromDewey);
    expect(await mapSql('thema_dewey(x)', deweys)).toEqual(expected);
    // Every class of the Dewey has a category.
    expect(expected.slice(0, 1000).filter((code) => code === null)).toEqual([]);
    expect(themaFromDewey('843.914')).toBe('FB');
    expect(themaFromDewey('841')).toBe('DC');
    expect(themaFromDewey('741.5944')).toBe('XAD');
    expect(themaFromDewey('741.5952')).toBe('XAM');
    expect(themaFromDewey('741.5973')).toBe('XAK');
    expect(themaFromDewey('741.5')).toBe('XA');
    expect(themaFromDewey('944.04')).toBe('NH');
  });

  it('thema_lcc is themaFromLcc', async () => {
    const lccs = [
      ...Object.keys(LCC_TO_THEMA).map((letters) => `${letters}1`),
      ...LCC_RANGES.flatMap(([letters, from, to]) => [
        `${letters}${from}`,
        `${letters}${to}`,
        `${letters}${to + 1}`,
      ]),
      'KJV444',
      'PQ2603',
      'PZ7',
      'PZ3',
      'W1',
      null,
    ];
    expect(await mapSql('thema_lcc(x)', lccs)).toEqual(lccs.map(themaFromLcc));
    expect(themaFromLcc('PZ7')).toBe('YF');
    expect(themaFromLcc('PZ3')).toBe('FB');
    expect(themaFromLcc('PN6747')).toBe('XA');
    expect(themaFromLcc('KJV444')).toBe('L');
    expect(themaFromLcc('W1')).toBeNull();
  });

  it('thema_subject is themaFromSubject', async () => {
    expect(await mapSql('thema_subject(x)', SUBJECTS)).toEqual(SUBJECTS.map(themaFromSubject));
    expect(themaFromSubject('Fiction, mystery & detective, general')).toBe('FF');
    expect(themaFromSubject('France, fiction')).toBe('FB');
    expect(themaFromSubject('Large type books')).toBeNull();
  });

  it('themaSql is themaCategories', async () => {
    const cases: { dewey: string | null; lcc: string | null; subjects: string[] | null }[] = [
      // A crime novel: the genre replaces the Dewey's plain "fiction".
      { dewey: '843.914', lcc: 'PQ2603', subjects: ['Fiction', 'Detective and mystery stories'] },
      // No subject: the Dewey alone, then the call number alone.
      { dewey: '843.914', lcc: null, subjects: null },
      { dewey: null, lcc: 'PQ2603', subjects: [] },
      // Literature of unknown form, which the subjects settle.
      { dewey: null, lcc: 'PQ2603', subjects: ['Science fiction'] },
      { dewey: null, lcc: 'PR6039', subjects: ['Fantasy fiction', 'Criticism and interpretation'] },
      // A study of the crime novel is not a crime novel.
      {
        dewey: '809.3',
        lcc: null,
        subjects: ['Detective and mystery stories', 'History and criticism'],
      },
      // History, with a subject that would say fiction.
      {
        dewey: '944.04',
        lcc: 'DC148',
        subjects: ['History', 'France, history, revolution, fiction'],
      },
      // Children's fiction, three genres: two are kept, then the class.
      { dewey: 'FIC', lcc: 'PZ7', subjects: ['Juvenile fiction', 'Fantasy', 'Adventure stories'] },
      // Subjects only, in any order.
      {
        dewey: null,
        lcc: null,
        subjects: ['Politics and government', 'History', 'Biography', 'Law'],
      },
      {
        dewey: null,
        lcc: null,
        subjects: ['Law', 'Biography', 'History', 'Politics and government'],
      },
      { dewey: null, lcc: null, subjects: ['  FICTION ', 'Large type books'] },
      { dewey: null, lcc: null, subjects: ['In library'] },
      { dewey: null, lcc: null, subjects: null },
      // Comics: the most precise code only, whichever signal gives it.
      { dewey: '741.5944', lcc: null, subjects: ['Comic books, strips', 'Humor'] },
      { dewey: '741.5', lcc: 'PN6790', subjects: ['Manga', 'Comic books, strips', 'Fantasy'] },
      { dewey: null, lcc: 'PN6747', subjects: ['Graphic novels'] },
      { dewey: '741.5952', lcc: null, subjects: null },
      { dewey: null, lcc: null, subjects: ['Comics & graphic novels, manga, general', 'Comics'] },
      // A novel whose work groups a comic or manga adaptation stays a novel.
      { dewey: '843.912', lcc: 'PQ2631', subjects: ['Comic books, strips', 'Fiction'] },
      { dewey: '823.912', lcc: null, subjects: ['Manga', 'Detective and mystery stories'] },
      { dewey: '813.3', lcc: 'PS1868', subjects: ['Manga'] },
    ];
    const values = cases.map(
      (c, i) =>
        `(${literal(c.dewey)}, ${literal(c.lcc)}, ${
          c.subjects === null ? 'NULL' : `[${c.subjects.map(sqlString).join(', ')}]`
        }::VARCHAR[], ${i})`,
    );
    const reader = await connection.runAndReadAll(
      `SELECT thema FROM (${themaSql(
        `(SELECT i, d AS dewey, l AS lcc, thema_subject_codes(s) AS codes
          FROM (VALUES ${values.join(', ')}) AS t(d, l, s, i))`,
      )}) ORDER BY i`,
    );
    const expected = cases.map((c) => themaCategories(c));
    expect(reader.getRowsJS().map((row) => row[0])).toEqual(expected);
    expect(expected).toEqual([
      ['FF'],
      ['FB'],
      ['D'],
      ['FL'],
      ['DS'],
      ['DS'],
      ['FB', 'NH'],
      ['FJ', 'FM', 'YF'],
      ['DN', 'JP', 'L'],
      ['DN', 'JP', 'L'],
      ['FB'],
      [],
      [],
      ['XAD'],
      ['FM', 'XAM'],
      ['XAB'],
      ['XAM'],
      ['XAM'],
      ['FB'],
      ['FF'],
      ['FB'],
    ]);
  });
});
