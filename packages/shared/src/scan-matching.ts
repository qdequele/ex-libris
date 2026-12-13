import { authorConsistent, compareTitles, normalizeTitle, tokenSimilarity } from './scan-text.ts';
import type { MatchStatus, ScanCandidate } from './scan.ts';

/**
 * Classification of a book read on a spine against the catalogue (`exlibris_editions`).
 *
 * The thresholds below are NOT calibrated yet: they were set by hand on synthetic cases and the
 * fixture shelf. Calibrate them with `pnpm eval:scan` on real annotated photos (brief: recall
 * ≥ 85 %, precision ≥ 95 % of the items classified `matched`).
 */

/** Hits requested per query (`limit`), with `showRankingScore`. */
export const MATCH_SEARCH_LIMIT = 5;
/** Candidates kept for an ambiguous item. */
export const MATCH_MAX_CANDIDATES = 3;

/** Title similarity (0..1) the best work needs to be `matched`. */
export const MATCH_MIN_TITLE_SIMILARITY = 0.85;
/** Same, when no author was read: the title alone must be nearly exact. */
export const MATCH_MIN_TITLE_SIMILARITY_WITHOUT_AUTHOR = 0.92;
/** Meilisearch ranking score the best hit needs to be `matched`. */
export const MATCH_MIN_RANKING_SCORE = 0.5;
/** How far ahead (in fit) of the next different work the best work must be to be `matched`. */
export const MATCH_MIN_MARGIN = 0.12;
/** Same, when no author was read. */
export const MATCH_MIN_MARGIN_WITHOUT_AUTHOR = 0.2;
/** A title read with fewer letters than this is never `matched` without an author ("Poèmes"). */
export const MATCH_MIN_TITLE_LETTERS_WITHOUT_AUTHOR = 8;
/** Below this title similarity a work is not a credible candidate: `not_found`. */
export const AMBIGUOUS_MIN_TITLE_SIMILARITY = 0.5;
/** Candidates kept for an ambiguous item must be within this fit of the best one. */
export const AMBIGUOUS_MAX_FIT_GAP = 0.35;

/** Fit adjustments. */
export const AUTHOR_MATCH_BONUS = 0.1;
export const AUTHOR_MISMATCH_PENALTY = 0.4;
export const VOLUME_MATCH_BONUS = 0.05;
export const VOLUME_MISMATCH_PENALTY = 0.3;
/** A volume read on the spine, but the work has none (the whole series, another book). */
export const VOLUME_MISSING_PENALTY = 0.1;
/** The work has a volume, none was read. */
export const VOLUME_UNEXPECTED_PENALTY = 0.15;

/**
 * A spine the catalogue does not hold is added as a personal book without asking when the model
 * read it with at least this confidence. Measured on a full home library (2026-12-13, 46 spines not
 * found): 31 of the 35 read at 0.8 or more were real books, the rest a CD box set, a poster and a
 * misread magazine; below 0.8, mostly spines cut at the photo's edge.
 */
export const OUTSIDE_CATALOGUE_MIN_CONFIDENCE = 0.8;

/**
 * Whether a spine the catalogue does not hold was read well enough to be added as a personal book
 * without asking: a complete title (no "…" where the text was cut), of a few letters at least, read
 * confidently. The daily catalogue check suggests a link if the catalogue gains it (author read).
 */
export function readWellOutsideCatalogue(item: {
  match_status: MatchStatus | null;
  raw_title: string | null;
  confidence: number | null;
  unreadable: boolean;
}): boolean {
  if (item.match_status !== 'not_found' || item.unreadable) return false;
  const title = item.raw_title?.trim() ?? '';
  if (title === '' || /\.\.\.|…/.test(title)) return false;
  if (normalizeTitle(title).tokens.join('').length < 3) return false;
  return (item.confidence ?? 0) >= OUTSIDE_CATALOGUE_MIN_CONFIDENCE;
}

/**
 * The thresholds of `classifyMatch` that decide between matched, ambiguous and not found. The
 * evaluation harness (`scripts/eval-scan`, `--sweep`) tries other values; the app always uses
 * `DEFAULT_MATCH_THRESHOLDS`.
 */
export interface MatchThresholds {
  minTitleSimilarity: number;
  minTitleSimilarityWithoutAuthor: number;
  minRankingScore: number;
  minMargin: number;
  minMarginWithoutAuthor: number;
  minTitleLettersWithoutAuthor: number;
  ambiguousMinTitleSimilarity: number;
  ambiguousMaxFitGap: number;
}

export const DEFAULT_MATCH_THRESHOLDS: Readonly<MatchThresholds> = Object.freeze({
  minTitleSimilarity: MATCH_MIN_TITLE_SIMILARITY,
  minTitleSimilarityWithoutAuthor: MATCH_MIN_TITLE_SIMILARITY_WITHOUT_AUTHOR,
  minRankingScore: MATCH_MIN_RANKING_SCORE,
  minMargin: MATCH_MIN_MARGIN,
  minMarginWithoutAuthor: MATCH_MIN_MARGIN_WITHOUT_AUTHOR,
  minTitleLettersWithoutAuthor: MATCH_MIN_TITLE_LETTERS_WITHOUT_AUTHOR,
  ambiguousMinTitleSimilarity: AMBIGUOUS_MIN_TITLE_SIMILARITY,
  ambiguousMaxFitGap: AMBIGUOUS_MAX_FIT_GAP,
});

/** A catalogue hit as returned by Meilisearch with `showRankingScore`. */
export interface CatalogueHit {
  id: string;
  title: string;
  subtitle: string | null;
  authors: string[];
  cover_id: number | null;
  first_publish_year: number | null;
  editions_count: number;
  _rankingScore?: number;
}

export interface ReadBook {
  title: string | null;
  author: string | null;
}

export interface MatchResult {
  status: MatchStatus;
  /** Work proposed when `matched`. */
  workId: string | null;
  /** See `ScanItem.candidates`. */
  candidates: ScanCandidate[];
  /** Short explanation, for logs and the evaluation report. */
  reason: string;
}

/**
 * Meilisearch queries for a read book: title and author together (the author ranks the right
 * work first), and the title alone (a misread author must not hide the work). One query when no
 * author was read. Empty for an unreadable spine.
 */
export function buildMatchQueries(book: ReadBook): string[] {
  const title = book.title?.trim();
  if (!title) return [];
  const author = book.author?.trim();
  return author ? [`${title} ${author}`, title] : [title];
}

interface Scored {
  hit: CatalogueHit;
  similarity: number;
  authorMatch: boolean | null;
  fit: number;
  /** Both volumes known and different: "Le Sorceleur IV" is not "Le Sorceleur - Livres 5 et 6". */
  volumeMismatch: boolean;
  /** Normalised title tokens and volume, to group duplicate works. */
  titleTokens: string[];
  volume: number | null;
}

function volumeAdjustment(read: number | null, candidate: number | null): number {
  if (read !== null && candidate !== null) {
    return read === candidate ? VOLUME_MATCH_BONUS : -VOLUME_MISMATCH_PENALTY;
  }
  if (read !== null) return -VOLUME_MISSING_PENALTY;
  if (candidate !== null) return -VOLUME_UNEXPECTED_PENALTY;
  return 0;
}

function score(book: ReadBook & { title: string }, hit: CatalogueHit): Scored {
  const titles = compareTitles(book.title, hit.title, hit.subtitle);
  const authorMatch = authorConsistent(book.author, hit.authors);
  let fit = titles.similarity + volumeAdjustment(titles.readVolume, titles.candidateVolume);
  if (authorMatch === true) fit += AUTHOR_MATCH_BONUS;
  if (authorMatch === false) fit -= AUTHOR_MISMATCH_PENALTY;
  const normalized = normalizeTitle(hit.title);
  return {
    hit,
    similarity: titles.similarity,
    authorMatch,
    fit,
    volumeMismatch:
      titles.readVolume !== null &&
      titles.candidateVolume !== null &&
      titles.readVolume !== titles.candidateVolume,
    titleTokens: normalized.tokens,
    volume: normalized.volume,
  };
}

function toCandidate(scored: Scored): ScanCandidate {
  const { hit } = scored;
  return {
    work_id: hit.id,
    title: hit.title,
    subtitle: hit.subtitle,
    authors: hit.authors,
    cover_id: hit.cover_id,
    first_publish_year: hit.first_publish_year,
    editions_count: hit.editions_count,
    score: Math.min(1, Math.max(0, hit._rankingScore ?? 0)),
    title_similarity: Math.round(scored.similarity * 1000) / 1000,
    author_match: scored.authorMatch,
  };
}

/**
 * Duplicate Open Library works of one book ("Madame Bovary" / "Madame Bovary - Illustrated
 * Edition", "Notre-Dame de Paris" / "Notre-Dame de Paris. 1482"): same volume, titles at least
 * this similar, and authors that agree (allowing a misspelt name: "Stendhal" / "Stenghal") or
 * cannot be compared (no author, another script).
 */
export const SAME_BOOK_MIN_TITLE_SIMILARITY = 0.85;

function sameBook(a: Scored, b: Scored): boolean {
  if (a.volume !== b.volume) return false;
  const titles = Math.max(
    tokenSimilarity(a.titleTokens, b.titleTokens),
    compareTitles(a.hit.title, b.hit.title).similarity,
  );
  if (titles < SAME_BOOK_MIN_TITLE_SIMILARITY) return false;
  // A work without author, or with its author in another script, is taken as a duplicate entry of
  // the same title: nothing says it is another book.
  if (a.hit.authors.length === 0) return true;
  return a.hit.authors.some((author) => authorConsistent(author, b.hit.authors) !== false);
}

/** Letters of a title, its volume number included ("Vagabond 22" is more than "Vagabond"). */
function letters(title: string): number {
  const { tokens, volume } = normalizeTitle(title);
  return tokens.join('').length + (volume === null ? 0 : String(volume).length);
}

/**
 * Classifies a read book given the catalogue hits of its queries (any order, duplicates
 * allowed):
 * - `matched` when the best work is clearly good (title similarity, ranking score, author
 *   consistent when one was read) and clearly ahead of the next *different* work. Duplicate
 *   Open Library works of the same book (same normalised title, volume and author surname) are
 *   one work: the most edited one represents them.
 * - `ambiguous` when credible works are close: the top 3 are kept.
 * - `not_found` otherwise, and always for an unreadable spine (`title` null).
 */
export function classifyMatch(
  book: ReadBook,
  hits: readonly CatalogueHit[],
  thresholds: Readonly<MatchThresholds> = DEFAULT_MATCH_THRESHOLDS,
): MatchResult {
  const t = thresholds;
  const title = book.title?.trim();
  if (!title) return { status: 'not_found', workId: null, candidates: [], reason: 'unreadable' };

  // Best score per hit id, then best representative per group (most edited on ties).
  const byId = new Map<string, CatalogueHit>();
  for (const hit of hits) {
    const previous = byId.get(hit.id);
    if (!previous || (hit._rankingScore ?? 0) > (previous._rankingScore ?? 0)) {
      byId.set(hit.id, hit);
    }
  }
  const scoredHits = [...byId.values()]
    .map((hit) => score({ title, author: book.author }, hit))
    .sort(
      (a, b) =>
        b.fit - a.fit ||
        (b.hit._rankingScore ?? 0) - (a.hit._rankingScore ?? 0) ||
        b.hit.editions_count - a.hit.editions_count,
    );
  // One representative per book: the best fit, the most edited among equals.
  const ranked: Scored[] = [];
  for (const scored of scoredHits) {
    const index = ranked.findIndex((kept) => sameBook(kept, scored));
    if (index < 0) ranked.push(scored);
    else {
      const kept = ranked[index]!;
      if (
        Math.abs(scored.fit - kept.fit) <= 1e-9 &&
        scored.hit.editions_count > kept.hit.editions_count
      ) {
        ranked[index] = scored;
      }
    }
  }
  const best = ranked[0];
  if (!best || best.similarity < t.ambiguousMinTitleSimilarity) {
    return { status: 'not_found', workId: null, candidates: [], reason: 'no credible title' };
  }

  const second = ranked[1];
  const margin = second ? best.fit - second.fit : Number.POSITIVE_INFINITY;
  const withAuthor = best.authorMatch === true;
  const minSimilarity = withAuthor ? t.minTitleSimilarity : t.minTitleSimilarityWithoutAuthor;
  const minMargin = withAuthor ? t.minMargin : t.minMarginWithoutAuthor;

  const blockers: string[] = [];
  if (best.similarity < minSimilarity) blockers.push(`title ${best.similarity.toFixed(2)}`);
  if ((best.hit._rankingScore ?? 0) < t.minRankingScore) blockers.push('ranking score');
  if (best.authorMatch === false) blockers.push('author mismatch');
  // Even alone, another volume of the series is never the book: the user picks.
  if (best.volumeMismatch) blockers.push('volume mismatch');
  if (margin < minMargin) blockers.push(`margin ${margin.toFixed(2)}`);
  if (!withAuthor && letters(title) < t.minTitleLettersWithoutAuthor) {
    blockers.push('short title without author');
  }

  if (blockers.length === 0) {
    return {
      status: 'matched',
      workId: best.hit.id,
      candidates: ranked.slice(0, MATCH_MAX_CANDIDATES).map(toCandidate),
      reason: `title ${best.similarity.toFixed(2)}, margin ${Number.isFinite(margin) ? margin.toFixed(2) : '∞'}`,
    };
  }
  const candidates = ranked
    .filter(
      (scored) =>
        scored.similarity >= t.ambiguousMinTitleSimilarity &&
        best.fit - scored.fit <= t.ambiguousMaxFitGap,
    )
    .slice(0, MATCH_MAX_CANDIDATES)
    .map(toCandidate);
  return { status: 'ambiguous', workId: null, candidates, reason: blockers.join(', ') };
}
