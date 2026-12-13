import type { Bbox } from './scan-geometry.ts';
import {
  MATCH_MAX_CANDIDATES,
  type CatalogueHit,
  type MatchResult,
  type ReadBook,
} from './scan-matching.ts';
import type { OcrLine } from './scan-ocr.ts';
import { authorConsistent, compareTitles } from './scan-text.ts';
import type { ScanCandidate } from './scan.ts';

/**
 * A model in the loop for the books the matching could not settle (ambiguous or not found): it
 * sees what was read on the spine, the text the phone read around it and the catalogue works the
 * searches returned, and picks the work, or none. It may first ask for other searches (an
 * original title, a corrected spelling). Pure functions: the prompt, and the reading of answers.
 */

/** Catalogue works shown to the model per book. */
export const RESOLVE_MAX_CANDIDATES = 8;
/** Extra searches the model may ask for, per book. */
export const RESOLVE_MAX_QUERIES = 2;
/** Lines of nearby text given per book. */
export const RESOLVE_MAX_NEARBY_LINES = 6;

export interface ResolveCandidate {
  work_id: string;
  title: string;
  subtitle: string | null;
  authors: string[];
  first_publish_year: number | null;
  editions_count: number;
}

export interface ResolveItem {
  /** Number shown to the model, from 1. */
  ref: number;
  title: string | null;
  author: string | null;
  /** Text the phone read on or right next to the spine. */
  nearby: string[];
  candidates: ResolveCandidate[];
}

export interface ResolveChoice {
  ref: number;
  workId: string | null;
  /** `sure`: the model would add the book without asking. */
  sure: boolean;
}

/** The catalogue works worth showing for a book: one per work, best title (and author) first. */
export function resolveCandidates(
  book: ReadBook,
  hits: readonly CatalogueHit[],
  max = RESOLVE_MAX_CANDIDATES,
): ResolveCandidate[] {
  const title = book.title ?? '';
  const seen = new Map<string, { hit: CatalogueHit; fit: number }>();
  for (const hit of hits) {
    if (seen.has(hit.id)) continue;
    const similarity = title ? compareTitles(title, hit.title, hit.subtitle).similarity : 0;
    const author = authorConsistent(book.author, hit.authors);
    const fit = similarity + (author === true ? 0.3 : author === false ? -0.2 : 0);
    seen.set(hit.id, { hit, fit: fit + (hit._rankingScore ?? 0) * 0.05 });
  }
  return [...seen.values()]
    .sort((a, b) => b.fit - a.fit || b.hit.editions_count - a.hit.editions_count)
    .slice(0, max)
    .map(({ hit }) => ({
      work_id: hit.id,
      title: hit.title,
      subtitle: hit.subtitle,
      authors: hit.authors.slice(0, 3),
      first_publish_year: hit.first_publish_year,
      editions_count: hit.editions_count,
    }));
}

/** Lines of text whose box overlaps the book's box (grown a little sideways), longest first. */
export function nearbyText(
  lines: readonly OcrLine[],
  bbox: Bbox | null,
  max = RESOLVE_MAX_NEARBY_LINES,
): string[] {
  if (!bbox) return [];
  const [x, y, w, h] = bbox;
  const pad = Math.max(w, 0.01) * 0.5;
  const left = x - pad;
  const right = x + w + pad;
  const top = y - 0.01;
  const bottom = y + h + 0.01;
  const texts = lines
    .filter((line) => {
      const [lx, ly, lw, lh] = line.box;
      return lx < right && lx + lw > left && ly < bottom && ly + lh > top;
    })
    .map((line) => line.text.trim())
    .filter((text) => text.length >= 2);
  return [...new Set(texts)].sort((a, b) => b.length - a.length).slice(0, max);
}

/** The default instructions; an evaluation may try others (`--resolve-prompt`). */
export const RESOLVE_INSTRUCTIONS = `You identify books photographed on a home bookshelf, mostly French editions.
For each numbered book you get: what a first reading of the spine gave (title, author, either may contain reading errors or be incomplete), the raw text the phone read around that spine, and catalogue works (Open Library and the BnF) found by searching.
Pick the catalogue work that is this book. Rules:
- The same title by another author is another book: never pick it.
- A work whose author is missing or written in another script (e.g. Japanese) can be the book when the title, volume number and context fit.
- A volume number on the spine must equal the work's volume number.
- Translations: the catalogue work may carry the original title; pick it only if you know it is the same book.
- When no work is this book, answer null. A wrong pick is worse than null.
- "sure": true only if you would add this exact work to the owner's library without asking them.`;

const QUERY_INSTRUCTIONS = `You help find books photographed on a home bookshelf, mostly French editions, in a catalogue (Open Library and the BnF, searched by title and author words).
For each numbered book you get what a first reading of the spine gave, the raw text the phone read around it, and the best works the first searches found (maybe none of them is the book).
Propose at most ${RESOLVE_MAX_QUERIES} other search queries per book that are more likely to find it: the corrected title, the title with the author's surname, the original title of a translation you know, the series name with the volume number. Do not repeat a query already tried. Propose nothing when the first works already hold the book or when you cannot do better.`;

function describeItem(item: ResolveItem, withCandidates: boolean): string {
  const lines = [
    `Book ${item.ref}: title ${JSON.stringify(item.title ?? '')}, author ${JSON.stringify(item.author ?? '')}`,
  ];
  if (item.nearby.length > 0)
    lines.push(`  text nearby: ${item.nearby.map((t) => JSON.stringify(t)).join(' | ')}`);
  if (withCandidates) {
    if (item.candidates.length === 0) lines.push('  catalogue works: none found');
    for (const candidate of item.candidates) {
      const title = candidate.subtitle
        ? `${candidate.title}: ${candidate.subtitle}`
        : candidate.title;
      const authors = candidate.authors.length > 0 ? candidate.authors.join(', ') : 'no author';
      const year = candidate.first_publish_year ?? '?';
      lines.push(
        `  - ${candidate.work_id}: ${JSON.stringify(title)} by ${authors} (${year}, ${candidate.editions_count} editions)`,
      );
    }
  }
  return lines.join('\n');
}

export function buildResolvePrompt(
  items: readonly ResolveItem[],
  instructions = RESOLVE_INSTRUCTIONS,
): { system: string; user: string } {
  return {
    system: instructions,
    user:
      items.map((item) => describeItem(item, true)).join('\n\n') +
      '\n\nAnswer with JSON only: {"books":[{"book":<number>,"work":"<work id>"|null,"sure":true|false}]}, one entry per book.',
  };
}

export function buildQueryPrompt(items: readonly (ResolveItem & { tried: string[] })[]): {
  system: string;
  user: string;
} {
  return {
    system: QUERY_INSTRUCTIONS,
    user:
      items
        .map(
          (item) =>
            `${describeItem({ ...item, candidates: item.candidates.slice(0, 3) }, true)}\n  queries tried: ${item.tried.map((q) => JSON.stringify(q)).join(' | ')}`,
        )
        .join('\n\n') +
      '\n\nAnswer with JSON only: {"books":[{"book":<number>,"queries":["…"]}]}, books without new queries left out.',
  };
}

/** The first JSON object of a model's answer (it may wrap it in a code block or prose). */
function jsonObject(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** The model's choices; a work not among the book's candidates is dropped (no invented ids). */
export function parseResolveAnswer(text: string, items: readonly ResolveItem[]): ResolveChoice[] {
  const parsed = jsonObject(text) as { books?: unknown } | null;
  const books = Array.isArray(parsed?.books) ? parsed.books : [];
  const byRef = new Map(items.map((item) => [item.ref, item]));
  const choices: ResolveChoice[] = [];
  for (const entry of books as { book?: unknown; work?: unknown; sure?: unknown }[]) {
    const item = typeof entry?.book === 'number' ? byRef.get(entry.book) : undefined;
    if (!item || choices.some((choice) => choice.ref === item.ref)) continue;
    const work =
      typeof entry.work === 'string' &&
      item.candidates.some((candidate) => candidate.work_id === entry.work)
        ? entry.work
        : null;
    choices.push({ ref: item.ref, workId: work, sure: work !== null && entry.sure === true });
  }
  return choices;
}

export function parseQueryAnswer(text: string, refs: readonly number[]): Map<number, string[]> {
  const parsed = jsonObject(text) as { books?: unknown } | null;
  const books = Array.isArray(parsed?.books) ? parsed.books : [];
  const queries = new Map<number, string[]>();
  for (const entry of books as { book?: unknown; queries?: unknown }[]) {
    if (typeof entry?.book !== 'number' || !refs.includes(entry.book)) continue;
    const list = Array.isArray(entry.queries)
      ? entry.queries
          .filter((q): q is string => typeof q === 'string' && q.trim().length >= 2)
          .map((q) => q.trim().slice(0, 120))
          .slice(0, RESOLVE_MAX_QUERIES)
      : [];
    if (list.length > 0) queries.set(entry.book, list);
  }
  return queries;
}

/** A catalogue hit as an item candidate, compared with what was read on the spine. */
export function candidateFromHit(book: ReadBook, hit: CatalogueHit): ScanCandidate {
  const similarity = book.title ? compareTitles(book.title, hit.title, hit.subtitle).similarity : 0;
  return {
    work_id: hit.id,
    title: hit.title,
    subtitle: hit.subtitle,
    authors: hit.authors,
    cover_id: hit.cover_id,
    first_publish_year: hit.first_publish_year,
    editions_count: hit.editions_count,
    score: Math.min(1, Math.max(0, hit._rankingScore ?? 0)),
    title_similarity: Math.round(similarity * 1000) / 1000,
    author_match: authorConsistent(book.author, hit.authors),
  };
}

/**
 * The match of a book once the model answered:
 * - a sure pick is `matched` (added without asking), the pick proposed;
 * - an unsure pick stays `ambiguous`, the pick offered first;
 * - no pick means no catalogue work is this book: `not_found`, the candidates kept so the owner can
 *   still choose one. Read clearly, it is added as a personal book (`readWellOutsideCatalogue`).
 */
export function applyResolveChoice(
  book: ReadBook,
  match: MatchResult,
  hits: readonly CatalogueHit[],
  choice: { workId: string | null; sure: boolean },
): MatchResult {
  const hit = choice.workId ? hits.find((candidate) => candidate.id === choice.workId) : undefined;
  if (!hit) {
    return { ...match, status: 'not_found', workId: null, reason: 'model: none of the works' };
  }
  const picked = candidateFromHit(book, hit);
  const others = match.candidates.filter((candidate) => candidate.work_id !== hit.id);
  const candidates = [picked, ...others].slice(0, MATCH_MAX_CANDIDATES);
  return choice.sure
    ? { status: 'matched', workId: hit.id, candidates, reason: 'model: sure' }
    : { status: 'ambiguous', workId: null, candidates, reason: 'model: not sure' };
}
