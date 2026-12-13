import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDuckDb, type DuckDb } from './duckdb.ts';
import {
  hashSources,
  planRefresh,
  referenceName,
  tooManyDeletes,
  type RefreshFiles,
} from './refresh.ts';
import { sqlString } from './sql.ts';

/** A catalogue document as a DuckDB row: the columns of `BookDocSchema`, in its order. */
function row(key: string, id: string, title: string): string {
  return `(${[
    sqlString(key),
    sqlString(id),
    'NULL',
    sqlString(title),
    'NULL',
    "['Emile Zola']",
    '1885',
    'NULL',
    "['fre']",
    '[]::VARCHAR[]',
    'NULL',
    '1',
    'NULL',
    '0',
    '0.5',
    "['FB']",
    "'843.8'",
    'NULL',
  ].join(', ')})`;
}
const COLUMNS =
  'key, id, edition_id, title, subtitle, authors, first_publish_year, publish_year, languages, ' +
  'isbns, publisher, editions_count, cover_id, edition_score, popularity, thema, dewey, lcc';

describe('refresh plan', () => {
  let tmp: string;
  let db: DuckDb;
  const file = (name: string) => path.join(tmp, name);

  async function write(name: string, rows: string[]): Promise<string> {
    await db.connection.run(
      `COPY (SELECT * FROM (VALUES ${rows.join(', ')}) AS t(${COLUMNS})) TO ${sqlString(file(name))} (FORMAT parquet)`,
    );
    return file(name);
  }
  async function keys(name: string): Promise<string[]> {
    const reader = await db.connection.runAndReadAll(
      `SELECT key FROM read_parquet(${sqlString(file(name))}) ORDER BY key`,
    );
    return reader.getRowsJS().map((r) => String(r[0]));
  }
  async function saveReference(name: string): Promise<string> {
    await db.connection.run(
      `COPY (SELECT key, hash FROM current) TO ${sqlString(file(name))} (FORMAT parquet)`,
    );
    return file(name);
  }
  const files = (sources: string[], reference: string | null): RefreshFiles => ({
    sources,
    reference,
    upserts: file('upserts.parquet'),
    deletes: file('deletes.parquet'),
  });

  beforeAll(async () => {
    tmp = mkdtempSync(path.join(os.tmpdir(), 'refresh-'));
    db = await openDuckDb(':memory:', { memoryLimit: '1GB', threads: 2, tempDirectory: tmp });
  });
  afterAll(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it('sends everything to an empty index, from every source', async () => {
    const ol = await write('ol.parquet', [
      row('OL1M', 'OL1W', 'Germinal'),
      row('OL2M', 'OL1W', 'Germinal'),
    ]);
    const bnf = await write('bnf.parquet', [row('BNFcb100', 'BNF0123456789abcdefW', 'Le violon')]);
    await hashSources(db.connection, [ol, bnf]);
    expect(await planRefresh(db.connection, files([ol, bnf], null))).toEqual({
      documents: 3,
      referenced: 0,
      added: 3,
      changed: 0,
      deleted: 0,
      unchanged: 0,
    });
    expect(await keys('upserts.parquet')).toEqual(['BNFcb100', 'OL1M', 'OL2M']);
  });

  it('sends only the new and changed documents, deletes the gone ones', async () => {
    const before = await write('before.parquet', [
      row('OL1M', 'OL1W', 'Germinal'),
      row('OL2M', 'OL1W', 'Germinal'),
      row('OL3M', 'OL2W', 'Nana'),
    ]);
    await hashSources(db.connection, [before]);
    const reference = await saveReference('reference.parquet');

    const after = await write('after.parquet', [
      row('OL1M', 'OL1W', 'Germinal'),
      row('OL2M', 'OL1W', 'Germinal (poche)'),
      row('OL4M', 'OL3W', "L'Assommoir"),
    ]);
    await hashSources(db.connection, [after]);
    expect(await planRefresh(db.connection, files([after], reference))).toEqual({
      documents: 3,
      referenced: 3,
      added: 1,
      changed: 1,
      deleted: 1,
      unchanged: 1,
    });
    expect(await keys('upserts.parquet')).toEqual(['OL2M', 'OL4M']);
    expect(await keys('deletes.parquet')).toEqual(['OL3M']);
  });

  it('fingerprints the content, not the file', async () => {
    const rows = [row('OL1M', 'OL1W', 'Germinal'), row('OL2M', 'OL1W', 'Germinal')];
    const first = await hashSources(db.connection, [await write('a.parquet', rows)]);
    const same = await hashSources(db.connection, [await write('b.parquet', [...rows].reverse())]);
    const other = await hashSources(db.connection, [
      await write('c.parquet', [row('OL1M', 'OL1W', 'Germinal'), row('OL2M', 'OL1W', 'Nana')]),
    ]);
    expect(same).toBe(first);
    expect(other).not.toBe(first);
  });

  it('refuses duplicate keys and ids the app rejects', async () => {
    const twice = await write('twice.parquet', [
      row('OL1M', 'OL1W', 'A'),
      row('OL1M', 'OL1W', 'B'),
    ]);
    await expect(hashSources(db.connection, [twice])).rejects.toThrow(/duplicate keys/);
    const unknown = await write('unknown.parquet', [
      row('DNB123', 'DNB0123456789abcdefW', 'Faust'),
    ]);
    await expect(hashSources(db.connection, [unknown])).rejects.toThrow(/does not accept/);
  });

  it('stops on mass deletions', () => {
    const plan = { documents: 0, referenced: 1000, added: 0, changed: 0, unchanged: 0 };
    expect(tooManyDeletes({ ...plan, deleted: 20 })).toBe(false);
    expect(tooManyDeletes({ ...plan, deleted: 21 })).toBe(true);
    expect(tooManyDeletes({ ...plan, referenced: 0, deleted: 0 })).toBe(false);
  });

  it('keeps one reference per instance and index', () => {
    const name = referenceName('https://ms.example/', 'exlibris_editions');
    expect(name).toBe(referenceName('https://ms.example', 'exlibris_editions'));
    expect(name).not.toBe(referenceName('https://ms.example', 'other'));
    expect(name).toMatch(/^refresh-[0-9a-f]{12}$/);
  });
});
