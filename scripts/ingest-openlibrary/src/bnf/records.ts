/**
 * Bibliographic records of the BnF catalogue's SRU API (UNIMARC in MARCXchange), read into the
 * fields the catalogue needs. Same reading as the data.bnf.fr dumps (`sql.ts`) wherever both
 * describe a record, so that `bnf-update` and `bnf-build` agree on titles, authors and work ids.
 */
import { createHash } from 'node:crypto';
import { normalizeIsbn } from '@exlibris/shared';
import { clean } from './authors.ts';

export interface BnfRecordAuthor {
  /** ARK name of the person's record; null while the BnF has not linked it (a new record). */
  ark: string | null;
  name: string;
}

export interface BnfRecord {
  ark: string;
  title: string;
  subtitle: string | null;
  authors: BnfRecordAuthor[];
  publisher: string | null;
  year: number | null;
  languages: string[];
  isbns: string[];
  /** Last change of the record at the BnF, `YYYY-MM-DD`. */
  modified: string;
}

interface Field {
  tag: string;
  subfields: { code: string; text: string }[];
}

const RECORD = /<srw:record>(.*?)<\/srw:record>/gs;
const ARK = /<[\w:]*record\b[^>]*\bid="ark:\/12148\/(cb[0-9a-z]+)"/;
const DATAFIELD = /<[\w:]*datafield\b[^>]*\btag="(\d{3})"[^>]*>(.*?)<\/[\w:]*datafield>/gs;
const SUBFIELD = /<[\w:]*subfield\b[^>]*\bcode="(\w)"[^>]*>([^<]*)</g;

const ARK_ALPHABET = '0123456789bcdfghjkmnpqrstvwxz';

/** `16961272` → `cb16961272f`: UNIMARC links a person by record number, without the check character. */
export function arkOfRecordNumber(number: string): string {
  const name = `cb${number}`;
  const sum = [...name].reduce(
    (total, char, i) => total + Math.max(0, ARK_ALPHABET.indexOf(char)) * (i + 1),
    0,
  );
  return `${name}${ARK_ALPHABET[sum % ARK_ALPHABET.length]}`;
}

/** Twin of the `bnf_norm` macro. */
export function bnfNorm(text: string): string {
  return text
    .toLowerCase()
    .replaceAll('œ', 'oe')
    .replaceAll('æ', 'ae')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Twin of the `bnf_key` macro. */
export function bnfKey(text: string): string {
  return bnfNorm(text) || text.trim().toLowerCase();
}

/**
 * Twin of the `bnf_work_id` macro, with one more kind: `n`, an author the BnF has named but not
 * linked to a person's record yet.
 */
export function bnfWorkId(kind: 'a' | 'n' | 'p' | 'k', a: string, b: string): string {
  const hash = createHash('md5').update([kind, a, b].join('\u001f')).digest('hex');
  return `BNF${hash.slice(0, 16)}W`;
}

/** The work only the BnF describes that this record belongs to (see `bnf_unmatched` in `sql.ts`). */
export function workIdOfRecord(record: BnfRecord): string {
  const title = bnfKey(record.title);
  const arks = record.authors.flatMap((author) => author.ark ?? []).sort();
  if (arks[0]) return bnfWorkId('a', title, arks[0]);
  const names = record.authors.map((author) => bnfKey(author.name)).sort();
  if (names[0]) return bnfWorkId('n', title, names[0]);
  if (record.publisher) return bnfWorkId('p', title, bnfKey(record.publisher));
  return bnfWorkId('k', record.ark, '');
}

/**
 * Whether a 70x/71x field names an author: relator code 070, or, in a record not catalogued yet,
 * « Auteur du texte » in full, or a main entry (700, 710) without any role.
 */
function isAuthor(field: Field): boolean {
  const relators = field.subfields.filter((s) => s.code === '4').map((s) => s.text);
  if (relators.length > 0) return relators.includes('070');
  if (field.subfields.some((s) => s.code === '3')) return false;
  const role = field.subfields.find((s) => s.code === 'c')?.text ?? '';
  return /^auteur/i.test(role) || (role === '' && /^7[01]0$/.test(field.tag));
}

function readAuthors(fields: readonly Field[]): BnfRecordAuthor[] {
  const authors = new Map<string, BnfRecordAuthor>();
  for (const field of fields) {
    if (!/^7[01][012]$/.test(field.tag) || !isAuthor(field)) continue;
    const of = (code: string) => field.subfields.filter((s) => s.code === code).map((s) => s.text);
    const name = field.tag.startsWith('70')
      ? [of('b')[0], of('a')[0]].filter(Boolean).join(' ')
      : [...of('a'), ...of('b')].join('. ');
    if (name === '') continue;
    const number = of('3')[0];
    const ark = number && /^\d{8}$/.test(number) ? arkOfRecordNumber(number) : null;
    authors.set(ark ?? bnfNorm(name), { ark, name });
  }
  return [...authors.values()];
}

/** « DL 2024 », « [2023] », « 2022- » → the year; the coded date of field 100 comes first. */
function readYear(fields: readonly Field[], maxYear: number): number | null {
  const coded = fields.find((f) => f.tag === '100')?.subfields.find((s) => s.code === 'a')?.text;
  const written = fields
    .filter((f) => f.tag === '210' || f.tag === '214')
    .flatMap((f) => f.subfields.filter((s) => s.code === 'd').map((s) => s.text));
  for (const text of [coded?.slice(9, 13), ...written]) {
    const year = Number(/\d{4}/.exec(text ?? '')?.[0]);
    if (year >= 1000 && year <= maxYear) return year;
  }
  return null;
}

/** One record, or null when it has no valid ISBN or no title: nothing the catalogue can use. */
function readRecord(xml: string, maxYear: number): BnfRecord | null {
  const ark = ARK.exec(xml)?.[1];
  const modified = /name="LastModificationDate">(\d{4})(\d{2})(\d{2})</.exec(xml);
  if (!ark || !modified) return null;
  const fields: Field[] = [...xml.matchAll(DATAFIELD)].map((match) => ({
    tag: match[1] ?? '',
    subfields: [...(match[2] ?? '').matchAll(SUBFIELD)]
      .map((s) => ({ code: s[1] ?? '', text: clean(s[2] ?? '') }))
      .filter((s) => s.text !== ''),
  }));
  const all = (tags: readonly string[], code: string) =>
    fields
      .filter((f) => tags.includes(f.tag))
      .flatMap((f) => f.subfields.filter((s) => s.code === code).map((s) => s.text));

  // 010 $a is the ISBN, 073 $a the barcode (an EAN, kept when it is an ISBN).
  const isbns = [
    ...new Set(all(['010', '073'], 'a').flatMap((text) => normalizeIsbn(text) ?? [])),
  ].sort();
  const main = fields.find((f) => f.tag === '200');
  const of = (code: string) =>
    main?.subfields.filter((s) => s.code === code).map((s) => s.text) ?? [];
  // A volume: « Œuvres complètes » + « XXIV », as the dumps write it.
  const title = [of('a')[0], of('h')[0]].filter(Boolean).join(' ');
  if (isbns.length === 0 || !of('a')[0]) return null;
  return {
    ark,
    title,
    subtitle: [...of('i'), ...of('e')].join(' : ') || null,
    authors: readAuthors(fields),
    publisher: all(['210', '214'], 'c')[0] ?? null,
    year: readYear(fields, maxYear),
    languages: [...new Set(all(['101'], 'a').filter((code) => /^[a-z]{3}$/.test(code)))].sort(),
    isbns,
    modified: modified.slice(1, 4).join('-'),
  };
}

export interface RecordPage {
  /** Records matching the query, all pages together. */
  total: number;
  /** ARK names on this page, records without an ISBN included. */
  arks: string[];
  records: BnfRecord[];
}

export function parseRecordPage(xml: string, maxYear: number): RecordPage {
  const total = /<srw:numberOfRecords>(\d+)</.exec(xml)?.[1];
  if (total === undefined) {
    const message = /<[\w:]*message>([^<]+)</.exec(xml)?.[1];
    throw new Error(message ? `BnF catalogue API: ${message}` : 'not an SRU response');
  }
  const blocks = [...xml.matchAll(RECORD)].map((match) => match[1] ?? '');
  return {
    total: Number(total),
    arks: blocks.flatMap((block) => ARK.exec(block)?.[1] ?? []),
    records: blocks.flatMap((block) => readRecord(block, maxYear) ?? []),
  };
}
