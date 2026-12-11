import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import { normalizeIsbn } from '@exlibris/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { macros, sqlString } from './sql.ts';

let instance: DuckDBInstance;
let connection: DuckDBConnection;

beforeAll(async () => {
  instance = await DuckDBInstance.create(':memory:');
  connection = await instance.connect();
  await connection.run(macros(2027));
});

afterAll(() => {
  connection.closeSync();
  instance.closeSync();
});

async function mapSql(expression: string, inputs: readonly (string | null)[]): Promise<unknown[]> {
  const values = inputs.map((input, i) => `(${input === null ? 'NULL' : sqlString(input)}, ${i})`);
  const reader = await connection.runAndReadAll(
    `SELECT ${expression} FROM (VALUES ${values.join(', ')}) AS t(x, i) ORDER BY i`,
  );
  return reader.getRowsJS().map((row) => row[0]);
}

function isbn13(first12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return `${first12}${(10 - (sum % 10)) % 10}`;
}

function isbn10(first9: string): string {
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(first9[i]) * (10 - i);
  const check = (11 - (sum % 11)) % 11;
  return `${first9}${check === 10 ? 'X' : check}`;
}

describe('ol_isbn13 (SQL) is equivalent to normalizeIsbn', () => {
  it('handles hand-picked cases', async () => {
    const inputs = [
      '978-0-306-40615-7',
      '9780306406157',
      '9780306406158', // bad check digit
      '0306406152',
      '0-306-40615-2',
      '030640615x', // lower-case x, invalid sum
      '080442957X', // valid with X
      '080442957x',
      '  978 0 306 40615 7  ',
      '978 0306406157', // non-breaking space (JS \s)
      '978 0306406157', // em space (JS \s)
      '978​0306406157', // zero-width space: not JS \s
      '978\u000b0306406157', // vertical tab (JS \s)
      '9770306406157', // 977 prefix
      '9790306406150',
      '979-10-90636-07-1',
      '123',
      '',
      'ISBN 0306406152',
      '0306406152 (pbk.)',
      '978030640615７', // full-width digit
      'ｘ',
      '306406152',
      '03064061520',
    ];
    const expected = inputs.map((input) => normalizeIsbn(input));
    expect(await mapSql('ol_isbn13(x)', inputs)).toEqual(expected);
    expect(expected.filter(Boolean).length).toBeGreaterThan(5);
  });

  it('agrees on random valid, corrupted and noisy inputs', async () => {
    let seed = 42;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const digits = (n: number) =>
      Array.from({ length: n }, () => Math.floor(random() * 10)).join('');
    const noise = [' ', '-', '\t', ' ', '　', 'x', 'X', '.', '', '﻿'];
    const inputs: string[] = [];
    for (let i = 0; i < 4000; i++) {
      let value =
        i % 4 === 0
          ? isbn10(digits(9))
          : i % 4 === 1
            ? isbn13(`97${random() < 0.5 ? 8 : 9}${digits(9)}`)
            : digits(i % 2 ? 10 : 13);
      if (random() < 0.3) {
        const at = Math.floor(random() * value.length);
        value = value.slice(0, at) + String(Math.floor(random() * 10)) + value.slice(at + 1); // corrupt a digit
      }
      if (random() < 0.4) {
        const at = Math.floor(random() * value.length);
        value =
          value.slice(0, at) + (noise[Math.floor(random() * noise.length)] ?? '') + value.slice(at);
      }
      inputs.push(random() < 0.2 ? value.toLowerCase() : value);
    }
    const expected = inputs.map((input) => normalizeIsbn(input));
    expect(await mapSql('ol_isbn13(x)', inputs)).toEqual(expected);
    expect(expected.filter(Boolean).length).toBeGreaterThan(1000);
  });
});

describe('ol_year', () => {
  it('returns the smallest plausible 4-digit year', async () => {
    const cases: [string | null, number | null][] = [
      ['1998', 1998],
      ['November 21, 1998', 1998],
      ['c1998', 1998],
      ['1998-2001', 1998],
      ['2001, c1998', 1998],
      ['2004-05-12', 2004],
      ['[199-]', null],
      ['19th century', null],
      ['0999', null],
      ['3000', null],
      ['2027', 2027],
      ['2028', null],
      ['12345 then 1850', 1850],
      ['１９９８', null],
      ['', null],
      [null, null],
    ];
    const years = await mapSql(
      'ol_year(x, ol_max_year())',
      cases.map(([input]) => input),
    );
    expect(years).toEqual(cases.map(([, year]) => year));
  });
});
