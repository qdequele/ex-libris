import { DuckDBInstance } from '@duckdb/node-api';
import type { BookDoc } from '@exlibris/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  arkOfRecordNumber,
  bnfKey,
  bnfNorm,
  bnfWorkId,
  parseRecordPage,
  workIdOfRecord,
  type BnfRecord,
} from './records.ts';
import { BNF_MACROS } from './sql.ts';
import { fetchRecords, matchWork, patchOf, planUpdate, type Catalogue } from './update.ts';

type Subfields = [code: string, text: string][];
const field = (tag: string, subfields: Subfields) =>
  `<mxc:datafield tag="${tag}" ind1=" " ind2=" ">${subfields
    .map(([code, text]) => `<mxc:subfield code="${code}">${text}</mxc:subfield>`)
    .join('\n')}</mxc:datafield>`;
const record = (ark: string, fields: string[], modified = '20261218') =>
  `<srw:record><srw:recordData><mxc:record format="UNIMARC" id="ark:/12148/${ark}" type="Bibliographic">
${fields.join('\n')}</mxc:record></srw:recordData><srw:extraRecordData>
<ixm:attr name="CreationDate">20261201</ixm:attr>
<ixm:attr name="LastModificationDate">${modified}</ixm:attr></srw:extraRecordData></srw:record>`;
const page = (records: string[], total = records.length) =>
  `<srw:numberOfRecords>${total}</srw:numberOfRecords><srw:records>${records.join('')}</srw:records>`;
const read = (ark: string, fields: string[]) => parseRecordPage(page([record(ark, fields)]), 2027);

const germinal: BnfRecord = {
  ark: 'cb100',
  title: 'Germinal',
  subtitle: null,
  authors: [{ ark: 'cb11907966z', name: 'Émile Zola' }],
  publisher: 'Pocket',
  year: 2026,
  languages: ['fre'],
  isbns: ['9782266000017'],
  modified: '2026-12-18',
};
const doc = (overrides: Partial<BookDoc>): BookDoc => ({
  key: 'OL1M',
  id: 'OL1W',
  edition_id: null,
  title: 'Germinal',
  subtitle: null,
  authors: ['Émile Zola'],
  first_publish_year: 1885,
  publish_year: 1990,
  languages: ['fre'],
  isbns: [],
  publisher: null,
  editions_count: 300,
  cover_id: 42,
  edition_score: 1,
  popularity: 0.6,
  thema: ['FB'],
  dewey: '843.8',
  lcc: null,
  ...overrides,
});
const catalogue = (overrides: Partial<Catalogue> = {}): Catalogue => ({
  byKeys: async () => [],
  byIsbns: async () => [],
  byWorks: async () => [],
  search: async (queries) => queries.map(() => []),
  maxEditions: async () => 6117,
  ...overrides,
});

afterEach(() => vi.restoreAllMocks());

describe('records', () => {
  it('reads a catalogued record', () => {
    const { records, arks, total } = read('cb475574004', [
      field('010', [
        ['a', '979-10-318-0675-4'],
        ['d', '18 EUR'],
      ]),
      field('073', [['a', '9791031806754']]),
      field('100', [['a', '20251010d2024    m  y0frey50      ba']]),
      field('101', [['a', 'fre']]),
      field('200', [
        ['a', 'Le féminisme &amp; libertaire'],
        ['e', 'des apports'],
        ['f', 'Irène Pereira'],
      ]),
      field('210', [
        ['a', 'Paris'],
        ['c', 'le Cavalier bleu'],
        ['d', 'DL 2024'],
      ]),
      field('700', [
        ['3', '16961272'],
        ['a', 'Pereira'],
        ['b', 'Irène'],
        ['4', '070'],
      ]),
      field('702', [
        ['3', '11905417'],
        ['a', 'Gorde'],
        ['b', 'Monique'],
        ['4', '440'],
      ]),
    ]);
    expect([total, arks]).toEqual([1, ['cb475574004']]);
    expect(records).toEqual([
      {
        ark: 'cb475574004',
        title: 'Le féminisme & libertaire',
        subtitle: 'des apports',
        authors: [{ ark: 'cb16961272f', name: 'Irène Pereira' }],
        publisher: 'le Cavalier bleu',
        year: 2024,
        languages: ['fre'],
        isbns: ['9791031806754'],
        modified: '2026-12-18',
      },
    ]);
  });

  it('reads a record the BnF has not finished: authors in full, year of the legal deposit', () => {
    const [entry] = read('cb48879067v', [
      field('010', [['a', '978-2-406-20300-1']]),
      field('100', [['a', '20261218d        m  y0frey50      ba']]),
      field('200', [
        ['a', 'Air force love'],
        ['h', 'Tome 2'],
        ['i', 'Someone'],
      ]),
      field('214', [['d', 'DL 2026']]),
      field('700', [
        ['a', 'Lhermelier'],
        ['b', 'Cyrille'],
      ]),
      field('702', [
        ['a', 'Doe'],
        ['b', 'Jane'],
        ['c', 'Auteur du texte'],
      ]),
      field('702', [
        ['a', 'Roe'],
        ['b', 'Ann'],
        ['c', 'Traducteur'],
      ]),
    ]).records;
    expect(entry).toMatchObject({
      title: 'Air force love Tome 2',
      subtitle: 'Someone',
      year: 2026,
      authors: [
        { ark: null, name: 'Cyrille Lhermelier' },
        { ark: null, name: 'Jane Doe' },
      ],
    });
  });

  it('leaves out a record without an ISBN, but counts it as read', () => {
    const result = read('cb1', [field('200', [['a', 'Revue']])]);
    expect(result).toMatchObject({ arks: ['cb1'], records: [] });
  });

  it("reports the API's own error", () => {
    expect(() => parseRecordPage('<sd:message>Index non supporté</sd:message>', 2027)).toThrow(
      'Index non supporté',
    );
  });

  it('computes the check character of an ARK', () => {
    expect(arkOfRecordNumber('45293987')).toBe('cb45293987g');
    expect(arkOfRecordNumber('41023439')).toBe('cb41023439w');
  });

  it('normalises titles and derives work ids as the build does', async () => {
    const instance = await DuckDBInstance.create(':memory:');
    const connection = await instance.connect();
    await connection.run(BNF_MACROS);
    for (const text of [
      'L’Œuvre — Été',
      '  Ça ira, n° 2 !',
      'Lætitia Ñandú',
      '進撃の巨人',
      'Straße',
    ]) {
      const rows = await connection.runAndReadAll(
        'SELECT bnf_norm($1), bnf_key($1), bnf_work_id($2, bnf_key($1), $3)',
        [text, 'a', 'cb11907966z'],
      );
      expect([bnfNorm(text), bnfKey(text), bnfWorkId('a', bnfKey(text), 'cb11907966z')]).toEqual(
        rows.getRowsJS()[0],
      );
    }
    connection.closeSync();
    instance.closeSync();
  });
});

describe('fetchRecords', () => {
  const book = (ark: string) =>
    record(ark, [field('010', [['a', '9782266000017']]), field('200', [['a', ark]])]);

  it('reads every page and retries a failure', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const asked: string[] = [];
    let failed = false;
    const fetchFn = vi.fn(async (input: unknown) => {
      const params = new URL(String(input)).searchParams;
      const start = Number(params.get('startRecord'));
      if (start === 101 && !failed) {
        failed = true;
        return new Response('', { status: 503 });
      }
      asked.push(params.get('query') ?? '');
      const size = start === 1 ? 100 : 50;
      return new Response(
        page(
          Array.from({ length: size }, (_, i) => book(`cb${start + i}`)),
          150,
        ),
      );
    });
    expect(await fetchRecords('2026-12-11', fetchFn as typeof fetch, 0)).toHaveLength(150);
    expect(asked).toHaveLength(2);
    expect(asked[0]).toBe('bib.lastmodificationdate >= "20261211" and bib.doctype all "a"');
  });

  it('fails when records are missing, or when there are none at all', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const answer = (xml: string) => (async () => new Response(xml)) as unknown as typeof fetch;
    await expect(fetchRecords('2026-12-11', answer(page([book('cb1')], 90)), 0)).rejects.toThrow(
      '1 records read out of 90',
    );
    await expect(fetchRecords('2026-12-11', answer(page([])), 0)).rejects.toThrow('no record');
  });
});

describe('planUpdate', () => {
  it('attaches an edition to its Open Library work, with what the work shares', async () => {
    const plan = await planUpdate(
      [germinal],
      catalogue({
        search: async () => [
          [
            doc({ id: 'OL9W', title: 'Germinal, étude' }),
            doc({ id: 'OL2W', editions_count: 2 }),
            doc({}),
          ],
        ],
      }),
    );
    expect(plan).toMatchObject({ matched: 1, known: 0 });
    expect(plan.additions).toEqual([
      doc({
        key: 'BNFcb100',
        isbns: ['9782266000017'],
        publisher: 'Pocket',
        publish_year: 2026,
        edition_score: 1_002_026,
        bnf_dump_date: '2026-12-18',
      } as Partial<BookDoc>),
    ]);
  });

  it('gives the editions of a work only the BnF describes one id', async () => {
    const paperback = { ...germinal, ark: 'cb101', isbns: ['9782266000024'], year: 2025 };
    const plan = await planUpdate([germinal, paperback], catalogue());
    expect(plan.additions).toHaveLength(2);
    expect(new Set(plan.additions.map((d) => d.id))).toEqual(new Set([workIdOfRecord(germinal)]));
    expect(plan.additions[0]).toMatchObject({
      editions_count: 2,
      first_publish_year: 2025,
      popularity: 0.126,
      cover_id: null,
    });
  });

  it('joins a BnF work the catalogue already has', async () => {
    const id = workIdOfRecord(germinal);
    const plan = await planUpdate(
      [germinal],
      catalogue({ byWorks: async () => [doc({ id, editions_count: 3, cover_id: null })] }),
    );
    expect(plan.additions[0]).toMatchObject({ id, editions_count: 3, first_publish_year: 1885 });
  });

  it('skips an ISBN the catalogue has, and adds a reprint once', async () => {
    const known = await planUpdate(
      [germinal],
      catalogue({ byIsbns: async () => [doc({ isbns: germinal.isbns })] }),
    );
    expect(known).toMatchObject({ additions: [], known: 1 });
    const reprint = { ...germinal, ark: 'cb099', year: 2001 };
    const plan = await planUpdate([reprint, germinal], catalogue());
    expect(plan.additions.map((d) => d.key)).toEqual(['BNFcb100']);
  });

  it('completes its own document without moving it to another work', async () => {
    const own = doc({
      key: 'BNFcb100',
      id: 'BNF0123456789abcdefW',
      authors: [],
      editions_count: 1,
      isbns: germinal.isbns,
      publisher: 'Pocket',
    });
    const plan = await planUpdate([germinal], catalogue({ byKeys: async () => [own] }));
    expect(plan.additions).toEqual([]);
    expect(plan.patches).toEqual([
      {
        key: 'BNFcb100',
        authors: ['Émile Zola'],
        publish_year: 2026,
        edition_score: 1_002_026,
        bnf_dump_date: '2026-12-18',
      },
    ]);
    const patched = { ...own, ...plan.patches[0] } as BookDoc;
    expect(patchOf(germinal, patched)).toBeNull();
  });

  it('keeps what a record no longer gives, and the authors of a shared work', () => {
    const own = doc({
      key: 'BNFcb100',
      publisher: 'Pocket',
      publish_year: 2026,
      isbns: germinal.isbns,
      edition_score: 1_002_026,
    });
    expect(patchOf({ ...germinal, publisher: null, authors: [] }, own)).toBeNull();
    expect(patchOf({ ...germinal, authors: [{ ark: null, name: 'Autre' }] }, own)).toBeNull();
  });

  it('does not match on the title alone', () => {
    expect(matchWork(germinal, [doc({ authors: ['Quelqu’un'] })])).toBeNull();
    expect(matchWork(germinal, [doc({ id: 'BNF0123456789abcdefW' })])).toBeNull();
  });
});
