/**
 * Text normalisation and fuzzy comparison of titles and author names, as read on a spine by a
 * vision model against the catalogue. Pure and dependency-free.
 */

/** Articles removed at the start of a title (French, English, German, Spanish, Italian). */
const LEADING_ARTICLES = new Set([
  'le',
  'la',
  'les',
  'l',
  'un',
  'une',
  'des',
  'the',
  'a',
  'an',
  'der',
  'die',
  'das',
  'el',
  'los',
  'las',
  'il',
  'lo',
  'gli',
]);

/** Name particles ignored when comparing authors. */
const NAME_PARTICLES = new Set([
  'de',
  'du',
  'des',
  'la',
  'le',
  'van',
  'von',
  'der',
  'den',
  'di',
  'da',
  'del',
  'y',
  'et',
  'and',
]);

/** Lower case, no diacritics, punctuation as spaces, single spaces. */
export function normalizeText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[œ]/g, 'oe')
    .replace(/[æ]/g, 'ae')
    .replace(/ß/g, 'ss')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// "[1/2]", "#4", "tome 2", "t. 2", "t2", "vol. 3", "volume 3", "book 2", "livre 1", "n° 4", "band 2" (on
// normalised text: "T.1" is "t 1" by then).
const VOLUME_PATTERN =
  /(^|\s)(?:tome|t|vol|volume|book|livre|band|tomo|n|no|nr)\s?(\d{1,3})(?=\s|$)/g;

export interface NormalizedTitle {
  /** Normalised tokens, without leading article and volume marker. */
  tokens: string[];
  /** Volume number found in the title ("T.1", "tome 2", "vol. 3", "#4", "Vagabond 22"), else null. */
  volume: number | null;
}

/** Normalises a title for comparison: see `normalizeText`, leading article and volume removed. */
export function normalizeTitle(value: string): NormalizedTitle {
  let volume: number | null = null;
  // "#4" and "[1/2]" first: `normalizeText` drops the punctuation.
  const marker = /#\s?(\d{1,3})\b|\[(\d{1,3})\s*\/\s*\d{1,3}\]/.exec(value);
  if (marker) volume = Number(marker[1] ?? marker[2]);
  const stripped = value.replace(/#\s?\d{1,3}\b|\[\d{1,3}\s*\/\s*\d{1,3}\]/g, ' ');
  const text = normalizeText(stripped).replace(
    VOLUME_PATTERN,
    (_match, space: string, digits: string) => {
      volume ??= Number(digits);
      return space;
    },
  );
  let tokens = text.split(' ').filter((token) => token !== '');
  // A bare number closing a longer title is a volume too: "Vagabond 22", "Ma revue 34".
  // Both sides are read the same way, so "Fahrenheit 451" still equals "Fahrenheit 451".
  const last = tokens[tokens.length - 1];
  if (volume === null && tokens.length > 1 && last !== undefined && /^\d{1,3}$/.test(last)) {
    volume = Number(last);
    tokens = tokens.slice(0, -1);
  }
  if (tokens.length > 1 && LEADING_ARTICLES.has(tokens[0] ?? '')) tokens = tokens.slice(1);
  return { tokens, volume };
}

/**
 * Optimal string alignment distance (Levenshtein with adjacent transpositions), capped: returns
 * `max + 1` as soon as the distance exceeds `max`.
 */
export function editDistance(a: string, b: string, max = Number.POSITIVE_INFINITY): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d: number[][] = Array.from({ length: rows }, (_, i) =>
    Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i < rows; i++) {
    let rowMin = Number.POSITIVE_INFINITY;
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const row = d[i]!;
      const prev = d[i - 1]!;
      let value = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, d[i - 2]![j - 2]! + 1);
      }
      row[j] = value;
      rowMin = Math.min(rowMin, value);
    }
    if (rowMin > max) return max + 1;
  }
  return d[rows - 1]![cols - 1]!;
}

/** Two tokens are the same word, allowing reading errors: 1 edit from 4 letters, 2 from 8. */
export function tokensMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const shortest = Math.min(a.length, b.length);
  const allowed = shortest >= 8 ? 2 : shortest >= 4 ? 1 : 0;
  return allowed > 0 && editDistance(a, b, allowed) <= allowed;
}

/** Characters of the matched tokens weigh more than short words ("de", "la"). */
function weight(tokens: readonly string[]): number {
  return tokens.reduce((sum, token) => sum + Math.min(token.length, 8), 0);
}

function weightedMatched(a: readonly string[], b: readonly string[]): number {
  const used = new Array<boolean>(b.length).fill(false);
  let total = 0;
  for (const token of a) {
    let found = b.findIndex((other, i) => !used[i] && other === token);
    if (found < 0) found = b.findIndex((other, i) => !used[i] && tokensMatch(token, other));
    if (found >= 0) {
      used[found] = true;
      total += Math.min(token.length, 8);
    }
  }
  return total;
}

/**
 * Similarity of two token lists, 0..1: a weighted F1 of the fuzzy token matches (long words
 * weigh more). 1 for the same words in any order.
 */
export function tokenSimilarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const matched = weightedMatched(a, b);
  if (matched === 0) return 0;
  const precision = matched / weight(a);
  const recall = weightedMatched(b, a) / weight(b);
  return (2 * precision * recall) / (precision + recall);
}

export interface TitleComparison {
  /** 0..1, best of the comparisons below. */
  similarity: number;
  /** Volume read on the spine and volume of the catalogue title (null when absent). */
  readVolume: number | null;
  candidateVolume: number | null;
}

/**
 * Main title: before a subtitle separator (":", " - "), without parenthesised notes ("(French
 * Edition)", "(le)", "(DICTIONNAIRE ET LEXIQUES)").
 */
function mainTitle(value: string): string {
  const main = value.split(/\s*:\s*|\s+[-–—]\s+/)[0] ?? value;
  const bare = main.replace(/\s*\([^)]*\)/g, ' ').trim();
  return bare || main;
}

/** A main title too short to be compared on its own ("Dr", "Les"). */
function tooShort(title: NormalizedTitle): boolean {
  return title.tokens.join('').length < 4;
}

/**
 * Compares a title read on a spine with a catalogue title (and subtitle). Tolerates a subtitle on
 * either side, reading errors, accents, case, punctuation and leading articles. Volume markers
 * are compared separately (`readVolume`, `candidateVolume`).
 */
export function compareTitles(
  read: string,
  candidateTitle: string,
  candidateSubtitle?: string | null,
): TitleComparison {
  const readFull = normalizeTitle(read);
  const readMain = normalizeTitle(mainTitle(read));
  const candidate = normalizeTitle(candidateTitle);
  const candidateMain = normalizeTitle(mainTitle(candidateTitle));
  const candidateFull = candidateSubtitle
    ? normalizeTitle(`${candidateTitle} ${candidateSubtitle}`)
    : candidate;
  const pairs: [NormalizedTitle, NormalizedTitle][] = [
    [readFull, candidate],
    [readFull, candidateFull],
    [readMain, candidate],
    [readMain, candidateMain],
    [readFull, candidateMain],
  ];
  let similarity = 0;
  for (const [a, b] of pairs) {
    // A main-title-only comparison must keep enough letters to stay meaningful.
    if (tooShort(a) || tooShort(b)) continue;
    similarity = Math.max(similarity, tokenSimilarity(a.tokens, b.tokens));
  }
  return {
    similarity,
    readVolume: readFull.volume,
    candidateVolume: candidate.volume ?? candidateFull.volume,
  };
}

function nameTokens(name: string): string[] {
  return normalizeText(name)
    .split(' ')
    .filter((token) => token !== '' && !NAME_PARTICLES.has(token));
}

/**
 * Whether an author read on a spine is consistent with one of the catalogue authors: a full name
 * token (≥ 3 letters, e.g. the surname) matches, allowing reading errors; initials are ignored
 * ("J.K. Rowling" ~ "J. K. Rowling", "A. de Saint-Exupéry" ~ "Antoine de Saint-Exupéry").
 * Returns null when nothing usable was read, or when no catalogue author can be compared (none
 * listed, or written in another script).
 */
export function authorConsistent(
  read: string | null,
  candidates: readonly string[],
): boolean | null {
  if (!read) return null;
  const readTokens = nameTokens(read).filter((token) => token.length >= 3);
  if (readTokens.length === 0) return null;
  // Only names written in the same script can be compared: "TAKEHIKO INOUE" read on a spine says
  // nothing against "井上雄彦" in the catalogue. No comparable name: unknown, not a mismatch.
  const readScript = latinScript(read);
  let compared = 0;
  for (const author of candidates) {
    if (latinScript(author) !== readScript) continue;
    const tokens = nameTokens(author).filter((token) => token.length >= 3);
    if (tokens.length === 0) continue;
    compared++;
    if (readTokens.some((token) => tokens.some((other) => tokensMatch(token, other)))) return true;
    // Names glued on a narrow spine: "saintexupery" vs "Antoine de Saint-Exupéry".
    for (let start = 0; start < tokens.length - 1; start++) {
      const glued = tokens.slice(start).join('');
      if (readTokens.some((token) => token.length >= 6 && tokensMatch(token, glued))) return true;
    }
  }
  return compared > 0 ? false : null;
}

/** Whether a name is mostly written in Latin letters (accents included). */
function latinScript(name: string): boolean {
  const letters = name.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return true;
  const latin = letters.filter((letter) => /\p{Script=Latin}/u.test(letter)).length;
  return latin * 2 >= letters.length;
}

/** Last significant token of an author name (surname), for grouping duplicate works. */
export function authorKey(name: string | undefined): string {
  if (!name) return '';
  const tokens = nameTokens(name).filter((token) => token.length >= 2);
  return tokens[tokens.length - 1] ?? '';
}
