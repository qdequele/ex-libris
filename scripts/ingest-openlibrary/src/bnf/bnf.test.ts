import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import { BookDocSchema, WORK_ID_REGEX } from '@exlibris/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { resolvePaths, type Paths } from '../paths.ts';
import { macros, sqlString } from '../sql.ts';
import {
  authorityName,
  bnfAuthors,
  bnfCataloguePersonsFile,
  cachedArks,
  nameTriple,
  parseAuthorityRecords,
  recordNumber,
  sruUrl,
} from './authors.ts';
import { bnfBuild, bnfTriplesFile, type BnfStats } from './build.ts';
import { parseSharePage } from './download.ts';
import { BNF_PREDICATES, createLineFilter } from './extract.ts';
import { BNF_MACROS } from './sql.ts';

const ARK = 'http://data.bnf.fr/ark:/12148/';
const TITLE = 'http://purl.org/dc/terms/title';
const ISBN = 'http://data.bnf.fr/ontology/bnf-onto/isbn';
const EAN = 'http://data.bnf.fr/ontology/bnf-onto/ean';
const YEAR = 'http://data.bnf.fr/ontology/bnf-onto/firstYear';
const PUBLISHER = 'http://rdvocab.info/Elements/publishersName';
const LANGUAGE = 'http://purl.org/dc/terms/language';
const AUT = 'http://id.loc.gov/vocabulary/relators/aut';
const NAME = 'http://xmlns.com/foaf/0.1/name';
const LABEL = 'http://www.w3.org/2004/02/skos/core#prefLabel';

const literal = (text: string, tail = '') =>
  `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"${tail}`;
const triple = (subject: string, predicate: string, object: string) =>
  `<${ARK}${subject}> <${predicate}> ${object} .`;
const manifestation = (ark: string, predicate: string, text: string, tail = '') =>
  triple(`${ark}#about`, predicate, literal(text, tail));
const language = (ark: string, code: string) =>
  triple(`${ark}#Expression`, LANGUAGE, `<http://id.loc.gov/vocabulary/iso639-2/${code}>`);
const author = (ark: string, person: string) =>
  triple(`${ark}#Expression`, AUT, `<${ARK}${person}#about>`);

/** The id `bnf_work_id` gives: 16 hexadecimal digits of the MD5 of what identifies the work. */
const bnfWorkId = (kind: 'a' | 'p' | 'k', a: string, b: string) =>
  `BNF${createHash('md5').update(`${kind}\u001f${a}\u001f${b}`).digest('hex').slice(0, 16)}W`;

describe('parseSharePage', () => {
  it('reads the view state and the link of each file', () => {
    const page = parseSharePage(`<form id="fileList">
      <a id="fileTable:18:j_id_2f" href="#" class="ui-commandlink">databnf_editions_nt.tar.gz</a>
      <a id="fileTable:69:j_id_2f" href="#">listeAll.txt</a>
      <input type="hidden" name="javax.faces.ViewState" id="j_id__v_0" value="abc+/=" /></form>`);
    expect(page.viewState).toBe('abc+/=');
    expect(page.links.get('databnf_editions_nt.tar.gz')).toBe('fileTable:18:j_id_2f');
    expect(page.links.size).toBe(2);
  });

  it('fails when the page is not the file list', () => {
    expect(() => parseSharePage('<html>maintenance</html>')).toThrow(/ViewState/);
  });
});

describe('createLineFilter', () => {
  const lines = [
    manifestation('cb1', TITLE, 'Kept'),
    triple('cb1#about', 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type', '<http://x/Y>'),
    // The predicate's URI inside a literal is not a predicate.
    manifestation('cb1', 'http://rdvocab.info/Elements/note', `see > <${TITLE}> "x"`),
    '<a> <b> .',
    '',
    manifestation('cb2', ISBN, '2-07-036822-X'),
  ];

  it('keeps the wanted predicates, whatever the chunk boundaries', () => {
    const text = Buffer.from(`${lines.join('\n')}\n`);
    for (const size of [1, 7, 64, text.length]) {
      const filter = createLineFilter(BNF_PREDICATES.editions);
      const out: Buffer[] = [];
      for (let i = 0; i < text.length; i += size)
        out.push(...filter.push(text.subarray(i, i + size)));
      out.push(...filter.end());
      expect(Buffer.concat(out).toString()).toBe(`${lines[0]}\n${lines[5]}\n`);
      expect(filter.lines).toBe(lines.length);
      expect(filter.kept).toBe(2);
    }
  });

  it('keeps a last line without a newline', () => {
    const filter = createLineFilter(BNF_PREDICATES.editions);
    const out = [...filter.push(Buffer.from(lines[0] ?? '')), ...filter.end()];
    expect(Buffer.concat(out).toString()).toBe(`${lines[0]}\n`);
  });
});

describe('macros', () => {
  let instance: DuckDBInstance;
  let connection: DuckDBConnection;
  const one = async (expression: string, input: string) =>
    (
      await connection.runAndReadAll(`SELECT ${expression} FROM (SELECT ${sqlString(input)} AS x)`)
    ).getRowsJS()[0]?.[0];

  beforeAll(async () => {
    instance = await DuckDBInstance.create(':memory:');
    connection = await instance.connect();
    await connection.run(BNF_MACROS);
  });
  afterAll(() => {
    connection.closeSync();
    instance.closeSync();
  });

  it('bnf_literal unwraps plain, tagged and typed literals', async () => {
    expect(await one('bnf_literal(x)', '"Le violon cassé : roman"')).toBe(
      'Le violon cassé : roman',
    );
    expect(await one('bnf_literal(x)', '"Amédée Thuillier"@fr')).toBe('Amédée Thuillier');
    expect(await one('bnf_literal(x)', '"1879"^^<http://www.w3.org/2001/XMLSchema#integer>')).toBe(
      '1879',
    );
    expect(await one('bnf_literal(x)', String.raw`"La \"Règle\" a\\b"`)).toBe('La "Règle" a\\b');
    expect(await one('bnf_literal(x)', '<http://data.bnf.fr/date/1879/>')).toBeNull();
    expect(await one('bnf_literal(x)', '"  "')).toBeNull();
  });

  it('bnf_norm compares without case, accents or punctuation', async () => {
    expect(await one('bnf_norm(x)', " L'Œuvre au noir : Récit… ")).toBe('l oeuvre au noir recit');
    expect(await one('bnf_norm(x)', 'Et si c’était vrai ?')).toBe('et si c etait vrai');
    expect(await one('bnf_norm(x)', 'Мастер и Маргарита')).toBe('');
  });

  it('bnf_key falls back on the text itself for another script', async () => {
    expect(await one('bnf_key(x)', ' Le Violon cassé ')).toBe('le violon casse');
    expect(await one('bnf_key(x)', ' Мастер и Маргарита ')).toBe('мастер и маргарита');
  });

  it('bnf_work_id is a stable work id of the catalogue', async () => {
    const id = await one(`bnf_work_id('a', x, 'emile zola')`, 'germinal');
    expect(id).toBe(bnfWorkId('a', 'germinal', 'emile zola'));
    expect(id).toMatch(WORK_ID_REGEX);
    expect(await one(`bnf_work_id('p', x, 'emile zola')`, 'germinal')).not.toBe(id);
  });

  it('bnf_title drops the statement of responsibility', async () => {
    expect(await one('bnf_title(x)', 'Germinal / Émile Zola ; préface de X')).toBe('Germinal');
    expect(await one('bnf_title(x)', 'Recto/verso')).toBe('Recto/verso');
  });
});

describe('bnf-authors', () => {
  const record = (ark: string, fields: string) =>
    `<srw:record><srw:recordData><mxc:record format="Unimarc" id="ark:/12148/${ark}" type="Authority">${fields}</mxc:record></srw:recordData></srw:record>`;
  const field = (tag: string, subfields: [string, string][]) =>
    `<mxc:datafield tag="${tag}" ind1=" " ind2="|">${subfields
      .map(([code, text]) => `<mxc:subfield code="${code}">${text}</mxc:subfield>`)
      .join('')}</mxc:datafield>`;
  const response = (records: string[]) =>
    `<?xml version="1.0"?><srw:searchRetrieveResponse><srw:numberOfRecords>${records.length}</srw:numberOfRecords><srw:records>${records.join('')}</srw:records></srw:searchRetrieveResponse>`;

  it('reads the name as written on a book', () => {
    const person = field('200', [
      ['a', 'Sarr'],
      ['b', 'Mohamed Mbougar'],
      ['f', '1990-....'],
    ]);
    expect(authorityName(person)).toBe('Mohamed Mbougar Sarr');
    expect(authorityName(field('200', [['a', 'Molière']]))).toBe('Molière');
    expect(
      authorityName(
        field('210', [
          ['a', 'Mus&#233;e du Louvre'],
          ['b', 'D&#xE9;partement des peintures'],
        ]),
      ),
    ).toBe('Musée du Louvre. Département des peintures');
    expect(authorityName(field('220', [['a', 'Rothschild']]))).toBe('Rothschild');
    // The words ignored when sorting are marked with control characters.
    expect(authorityName(field('210', [['a', '\u0098Les \u009cAmis &amp; Cie']]))).toBe(
      'Les Amis & Cie',
    );
    expect(authorityName(field('300', [['a', 'Romancier']]))).toBeNull();
  });

  it('reads the records of a response by ARK name', () => {
    const xml = response([
      record(
        'cb16961272f',
        field('100', [['a', '20150101']]) +
          field('200', [
            ['a', 'Sarr'],
            ['b', 'Mohamed Mbougar'],
          ]),
      ),
      record(
        'cb11909467d',
        field('200', [
          ['a', 'Karvovski'],
          ['b', 'Alexandre'],
        ]),
      ),
      record('cb000000001', field('300', [['a', 'no heading']])),
    ]);
    expect([...parseAuthorityRecords(xml)]).toEqual([
      ['cb16961272f', 'Mohamed Mbougar Sarr'],
      ['cb11909467d', 'Alexandre Karvovski'],
    ]);
  });

  it('asks for record numbers, a batch per request', () => {
    expect(recordNumber('cb16961272f')).toBe('16961272');
    const url = new URL(sruUrl(['cb16961272f', 'cb119094675']));
    expect(url.origin + url.pathname).toBe('https://catalogue.bnf.fr/api/SRU');
    expect(url.searchParams.get('query')).toBe('aut.recordid any "16961272 11909467"');
    expect(url.searchParams.get('maximumRecords')).toBe('2');
  });

  it('appends names and unknown authors to the cache, and does not ask twice', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'ingest-bnf-authors-'));
    try {
      const paths = resolvePaths(tmp);
      mkdirSync(paths.bnfDir, { recursive: true });
      const file = bnfCataloguePersonsFile(paths);
      writeFileSync(file, `${nameTriple('cb11909467d', 'Alexandre Karvovski')}\n`);
      const asked: string[] = [];
      const fetchFn = (async (input: string | URL | Request) => {
        asked.push(new URL(String(input)).searchParams.get('query') ?? '');
        return new Response(
          response([
            record(
              'cb16961272f',
              field('200', [
                ['a', 'Sarr "M"'],
                ['b', 'Mohamed'],
              ]),
            ),
          ]),
        );
      }) as typeof fetch;
      const arks = ['cb11909467d', 'cb16961272f', 'cb99999999x'];
      expect(await bnfAuthors(paths, { arks, fetchFn })).toEqual({
        asked: 2,
        named: 1,
        unknown: 1,
      });
      expect(asked).toEqual(['aut.recordid any "16961272 99999999"']);
      expect(readFileSync(file, 'utf8').split('\n').slice(1, 3)).toEqual([
        String.raw`<http://data.bnf.fr/ark:/12148/cb16961272f#about> <http://xmlns.com/foaf/0.1/name> "Mohamed Sarr \"M\"" .`,
        '# unknown cb99999999x',
      ]);
      expect([...cachedArks(file)].sort()).toEqual([...arks].sort());
      expect(await bnfAuthors(paths, { arks, fetchFn })).toEqual({
        asked: 0,
        named: 0,
        unknown: 0,
      });
      expect(asked.length).toBe(1);
    } finally {
      vi.restoreAllMocks();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('bnfBuild', () => {
  let tmp: string;
  let paths: Paths;
  let stats: BnfStats;
  let rows: Record<string, unknown>[];

  const year = (value: number) =>
    [`${value}`, '^^<http://www.w3.org/2001/XMLSchema#integer>'] as const;
  // 9782070360024 is in the catalogue; the others are not.
  const editions = [
    // Known ISBN: nothing to add.
    manifestation('cb100', TITLE, 'Germinal'),
    manifestation('cb100', ISBN, '2-07-036002-4'),
    // New French edition of OL1W: same title and author, written differently.
    manifestation('cb200', TITLE, 'GERMINAL : roman / Émile Zola'),
    manifestation('cb200', ISBN, '2-253-00422-7'),
    manifestation('cb200', EAN, '9782253004226'),
    manifestation('cb200', ISBN, 'Rel.'),
    manifestation('cb200', YEAR, ...year(1983)),
    manifestation('cb200', PUBLISHER, 'Librairie générale française'),
    language('cb200', 'fre'),
    // A reprint with the same ISBN, older: dropped.
    manifestation('cb201', TITLE, 'Germinal'),
    manifestation('cb201', ISBN, '2-253-00422-7'),
    manifestation('cb201', YEAR, ...year(1978)),
    // Same title as OL1W but another author: a work of its own.
    manifestation('cb300', TITLE, 'Germinal'),
    manifestation('cb300', ISBN, '978-2-08-070191-6'),
    manifestation('cb300', YEAR, ...year(3000)),
    // Its author is in no dump: the editions are one work all the same, without a name.
    manifestation('cb400', TITLE, 'Les régimes, c’est fini !'),
    manifestation('cb400', EAN, '9782889118076'),
    manifestation('cb401', TITLE, 'Les régimes, c’est fini ! : poche'),
    manifestation('cb401', EAN, '9782010000072'),
    manifestation('cb401', PUBLISHER, 'Pocket'),
    // Neither author nor publisher: a work alone.
    manifestation('cb410', TITLE, 'Anonyme'),
    manifestation('cb410', EAN, '9782010000089'),
    // Two Open Library works share title and author: the most-edited one wins.
    manifestation('cb500', TITLE, 'Poésies'),
    manifestation('cb500', ISBN, '978-2-07-032068-4'),
    language('cb500', 'fre'),
    language('cb500', 'eng'),
    // No valid ISBN, or no title: ignored.
    manifestation('cb600', TITLE, 'Sans ISBN'),
    manifestation('cb600', EAN, '3760123456789'),
    manifestation('cb700', ISBN, '2-07-040850-7'),
    // Two editions of a book Open Library does not have: one BnF work.
    manifestation('cb800', TITLE, 'Le violon cassé : roman'),
    manifestation('cb800', EAN, '9782010000010'),
    manifestation('cb800', YEAR, ...year(1885)),
    language('cb800', 'fre'),
    manifestation('cb801', TITLE, 'LE VIOLON CASSE'),
    manifestation('cb801', EAN, '9782010000027'),
    manifestation('cb801', YEAR, ...year(1879)),
    manifestation('cb801', PUBLISHER, 'Hachette'),
    // Without an author name, the publisher stands in: the yearly editions are one work.
    manifestation('cb810', TITLE, 'Guide de la Bretagne'),
    manifestation('cb810', EAN, '9782010000034'),
    manifestation('cb810', YEAR, ...year(2019)),
    manifestation('cb810', PUBLISHER, 'Hachette'),
    manifestation('cb811', TITLE, 'Guide de la Bretagne'),
    manifestation('cb811', EAN, '9782010000041'),
    manifestation('cb811', YEAR, ...year(2020)),
    manifestation('cb811', PUBLISHER, 'Hachette'),
    // Same title from another publisher: another work.
    manifestation('cb812', TITLE, 'Guide de la Bretagne'),
    manifestation('cb812', EAN, '9782010000058'),
    manifestation('cb812', PUBLISHER, 'Gallimard'),
    // A title in another script is compared as written.
    manifestation('cb820', TITLE, 'Мастер и Маргарита'),
    manifestation('cb820', EAN, '9782010000065'),
    language('cb820', 'rus'),
  ];
  const contributions = [
    author('cb100', 'cb900'),
    author('cb200', 'cb900'),
    author('cb201', 'cb900'),
    author('cb300', 'cb901'),
    author('cb400', 'cb999'),
    author('cb500', 'cb902'),
    author('cb500', 'cb901'),
    author('cb800', 'cb904'),
    author('cb801', 'cb904'),
    // A second author, absent from the dumps: the work stays the first author's.
    author('cb801', 'cb999'),
    author('cb401', 'cb999'),
    author('cb820', 'cb905'),
  ];
  const persons = [triple('cb900#about', NAME, literal('Émile Zola'))];
  const elementary = [
    triple('cb901', LABEL, literal('Jean Dupont (1950-....)', '@fr')),
    triple('cb902#about', NAME, literal('Arthur Rimbaud')),
    triple('cb902', LABEL, literal('Arthur Rimbaud (1854-1891)', '@fr')),
    triple('cb904#about', NAME, literal('Amédée Thuillier')),
  ];
  const organizations = [triple('cb903', LABEL, literal('Musée du Louvre', '@fr'))];

  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    tmp = mkdtempSync(path.join(os.tmpdir(), 'ingest-bnf-'));
    paths = resolvePaths(tmp);
    mkdirSync(paths.bnfDir, { recursive: true });
    mkdirSync(paths.buildDir, { recursive: true });
    const write = (kind: Parameters<typeof bnfTriplesFile>[1], lines: string[]) =>
      writeFileSync(bnfTriplesFile(paths, kind), `${lines.join('\n')}\n`);
    write('editions', editions);
    write('contributions', contributions);
    write('persons', persons);
    write('elementary_persons', elementary);
    write('organizations', organizations);
    // What `bnf-authors` leaves: a name the dumps lack, an author the catalogue does not know.
    writeFileSync(
      bnfCataloguePersonsFile(paths),
      `${nameTriple('cb905', 'Михаил Булгаков')}\n# unknown cb998\n`,
    );

    const instance = await DuckDBInstance.create(':memory:');
    const connection = await instance.connect();
    // The catalogue: the columns of editions.parquet the build reads.
    await connection.run(macros(2027));
    await connection.run(`COPY (SELECT * FROM (VALUES
      ('OL1M', 'OL1W', 'Germinal', ['Emile Zola'], 1885, 40, 11, 1000, 0.9, ['9782070360024'], ['FB'], '843.8', 'PQ2504'),
      ('OL2M', 'OL1W', 'Germinal', ['Emile Zola'], 1885, 40, 22, 1101999, 0.9, []::VARCHAR[], ['FB'], '843.8', 'PQ2504'),
      ('OL3M', 'OL2W', 'Poesies', ['Arthur Rimbaud'], 1895, 3, NULL, 0, 0.3, []::VARCHAR[], ['DC'], NULL, NULL),
      ('OL4M', 'OL3W', 'Poésies', ['Arthur Rimbaud'], 1891, 12, NULL, 0, 0.6, []::VARCHAR[], []::VARCHAR[], NULL, NULL)
    ) AS t(key, id, title, authors, first_publish_year, editions_count, cover_id, edition_score, popularity, isbns, thema, dewey, lcc)
    ) TO ${sqlString(paths.parquet)} (FORMAT parquet)`);

    stats = await bnfBuild(paths, { memoryLimit: '1GB', threads: 2 });
    rows = (
      await connection.runAndReadAll(`SELECT * FROM read_parquet(${sqlString(paths.bnfParquet)})`)
    ).getRowObjectsJS();
    connection.closeSync();
    instance.closeSync();
  }, 60_000);

  afterAll(() => {
    vi.restoreAllMocks();
    rmSync(tmp, { recursive: true, force: true });
  });

  // An edition with only what the fixture gives it.
  const edition = {
    edition_id: null,
    subtitle: null,
    publish_year: null,
    first_publish_year: null,
    languages: [] as string[],
    publisher: null,
    cover_id: null,
    edition_score: 0,
    thema: [] as string[],
    dewey: null,
    lcc: null,
  };
  /** Popularity of a work with this many editions, the catalogue's most-edited work having 40. */
  const popularity = (count: number) =>
    Math.round((Math.log(1 + count) / Math.log(41)) * 10_000) / 10_000;

  it('attaches the new editions of an Open Library work to it', () => {
    expect(rows.filter((row) => String(row.id).startsWith('OL'))).toEqual([
      {
        key: 'BNFcb200',
        id: 'OL1W',
        edition_id: null,
        title: 'GERMINAL',
        subtitle: 'roman',
        authors: ['Emile Zola'],
        first_publish_year: 1885,
        publish_year: 1983,
        languages: ['fre'],
        isbns: ['9782253004226'],
        publisher: 'Librairie générale française',
        editions_count: 40,
        // The cover of the work's best edition.
        cover_id: 22,
        edition_score: 1_001_983,
        popularity: 0.9,
        // The work's categories.
        thema: ['FB'],
        dewey: '843.8',
        lcc: 'PQ2504',
      },
      {
        ...edition,
        key: 'BNFcb500',
        id: 'OL3W',
        title: 'Poésies',
        authors: ['Arthur Rimbaud'],
        first_publish_year: 1891,
        languages: ['eng', 'fre'],
        isbns: ['9782070320684'],
        editions_count: 12,
        edition_score: 1_000_000,
        popularity: 0.6,
      },
    ]);
  });

  it('gives the others a work of their own, shared by the same title and author', () => {
    const violin = {
      id: bnfWorkId('a', 'le violon casse', 'cb904'),
      // The first year of the work's editions.
      authors: ['Amédée Thuillier'],
      first_publish_year: 1879,
      editions_count: 2,
      popularity: popularity(2),
    };
    const guide = {
      id: bnfWorkId('p', 'guide de la bretagne', 'hachette'),
      authors: [],
      first_publish_year: 2019,
      editions_count: 2,
      popularity: popularity(2),
      title: 'Guide de la Bretagne',
      publisher: 'Hachette',
    };
    const diets = {
      id: bnfWorkId('a', 'les regimes c est fini', 'cb999'),
      title: 'Les régimes, c’est fini !',
      authors: [],
      editions_count: 2,
      popularity: popularity(2),
    };
    const alone = { editions_count: 1, popularity: popularity(1) };
    const expected = [
      {
        ...edition,
        ...violin,
        key: 'BNFcb800',
        title: 'Le violon cassé',
        subtitle: 'roman',
        publish_year: 1885,
        languages: ['fre'],
        isbns: ['9782010000010'],
        edition_score: 1_001_885,
      },
      {
        ...edition,
        ...violin,
        key: 'BNFcb801',
        title: 'LE VIOLON CASSE',
        publish_year: 1879,
        isbns: ['9782010000027'],
        publisher: 'Hachette',
        edition_score: 1879,
      },
      {
        ...edition,
        ...guide,
        key: 'BNFcb810',
        publish_year: 2019,
        isbns: ['9782010000034'],
        edition_score: 2019,
      },
      {
        ...edition,
        ...guide,
        key: 'BNFcb811',
        publish_year: 2020,
        isbns: ['9782010000041'],
        edition_score: 2020,
      },
      {
        ...edition,
        ...alone,
        key: 'BNFcb812',
        id: bnfWorkId('p', 'guide de la bretagne', 'gallimard'),
        title: 'Guide de la Bretagne',
        authors: [],
        isbns: ['9782010000058'],
        publisher: 'Gallimard',
      },
      {
        ...edition,
        ...alone,
        key: 'BNFcb300',
        id: bnfWorkId('a', 'germinal', 'cb901'),
        title: 'Germinal',
        authors: ['Jean Dupont'],
        isbns: ['9782080701916'],
      },
      {
        ...edition,
        ...diets,
        key: 'BNFcb400',
        isbns: ['9782889118076'],
      },
      {
        ...edition,
        ...diets,
        key: 'BNFcb401',
        subtitle: 'poche',
        isbns: ['9782010000072'],
        publisher: 'Pocket',
      },
      {
        ...edition,
        ...alone,
        key: 'BNFcb410',
        id: bnfWorkId('k', 'cb410', ''),
        title: 'Anonyme',
        authors: [],
        isbns: ['9782010000089'],
      },
      {
        ...edition,
        ...alone,
        key: 'BNFcb820',
        id: bnfWorkId('a', 'мастер и маргарита', 'cb905'),
        title: 'Мастер и Маргарита',
        authors: ['Михаил Булгаков'],
        languages: ['rus'],
        isbns: ['9782010000065'],
      },
    ];
    const byKey = (a: Record<string, unknown>, b: Record<string, unknown>) =>
      String(a.key) < String(b.key) ? -1 : 1;
    const own = rows.filter((row) => String(row.id).startsWith('BNF'));
    expect([...own].sort(byKey)).toEqual([...expected].sort(byKey));
    expect(new Set(own.map((row) => row.id)).size).toBe(7);
  });

  it('writes valid catalogue documents, most-edited works first, a work together', () => {
    for (const row of rows) expect(BookDocSchema.safeParse(row).success).toBe(true);
    const order = (row: Record<string, unknown>) =>
      `${String(1000 - Number(row.editions_count)).padStart(4, '0')} ${String(row.id)} ${String(row.key)}`;
    expect(rows.map(order)).toEqual(rows.map(order).sort());
    expect(rows.length).toBe(12);
  });

  it('counts what it found', () => {
    expect(stats).toEqual({
      // cb700 has an ISBN but no title: counted here, never exported.
      records_with_isbn: 15,
      isbns: 14,
      records_known: 1,
      editions_new: 12,
      editions_matched: 2,
      works_matched: 2,
      isbns_matched: 2,
      editions_bnf_works: 10,
      works_bnf: 7,
      editions_without_author: 6,
      isbns_bnf_works: 10,
    });
  });
});
