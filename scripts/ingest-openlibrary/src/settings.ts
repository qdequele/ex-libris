import { LIBRARY_SETTINGS } from '@exlibris/shared';
import type { Settings } from 'meilisearch';

export const POPULARITY_RULE = 'popularity:desc';

/** Settings of the catalogue index (`BOOKS_INDEX`). `rankingRules` is derived from the instance's defaults. */
export const BOOKS_SETTINGS = {
  searchableAttributes: ['title', 'subtitle', 'authors', 'edition_titles', 'isbns'],
  filterableAttributes: ['isbns', 'languages', 'first_publish_year'],
  sortableAttributes: ['first_publish_year', 'popularity'],
  // Typos stay on for titles read by a vision model; an ISBN must match exactly.
  typoTolerance: { enabled: true, disableOnAttributes: ['isbns'] },
  // Word-level proximity is the slowest part of indexing tens of millions of documents.
  proximityPrecision: 'byAttribute',
} as const satisfies Settings;

/** Settings of the library index (`LIBRARY_INDEX`), defined with its documents in packages/shared. */
export const LIBRARY_SETTINGS_FOR_SETUP = {
  searchableAttributes: [...LIBRARY_SETTINGS.searchableAttributes],
  filterableAttributes: [...LIBRARY_SETTINGS.filterableAttributes],
  sortableAttributes: [...LIBRARY_SETTINGS.sortableAttributes],
  typoTolerance: {
    enabled: LIBRARY_SETTINGS.typoTolerance.enabled,
    disableOnAttributes: [...LIBRARY_SETTINGS.typoTolerance.disableOnAttributes],
  },
} satisfies Settings;

/**
 * The index's current ranking rules (its defaults on a new index) with popularity right after
 * `typo` (or `words`, or first). Placed last, it came after `proximity` and `attributeRank`: with
 * the French works loaded, « 1984 orwell » ranked a one-edition study titled "1984 de George
 * Orwell" above the novel and its 728 editions.
 */
export function withPopularityRule(current: readonly string[]): string[] {
  const rules = current.filter((rule) => !rule.startsWith('popularity:'));
  const anchor = rules.includes('typo') ? 'typo' : rules.includes('words') ? 'words' : null;
  const at = anchor ? rules.indexOf(anchor) + 1 : 0;
  return [...rules.slice(0, at), POPULARITY_RULE, ...rules.slice(at)];
}

function sameList(a: readonly unknown[], b: readonly unknown[], ordered: boolean): boolean {
  if (a.length !== b.length) return false;
  const [x, y] = ordered ? [a, b] : [[...a].map(String).sort(), [...b].map(String).sort()];
  return x.every((value, i) => value === y[i]);
}

/** The subset of `desired` that differs from `current`, so a re-run enqueues nothing. */
export function settingsDiff(current: Settings, desired: Settings): Settings {
  const diff: Settings = {};
  const lists = [
    ['searchableAttributes', true],
    ['rankingRules', true],
    ['filterableAttributes', false],
    ['sortableAttributes', false],
  ] as const;
  for (const [key, ordered] of lists) {
    const want = desired[key];
    if (want && !sameList(current[key] ?? [], want, ordered)) Object.assign(diff, { [key]: want });
  }
  const wantTypos = desired.typoTolerance;
  const haveTypos = current.typoTolerance;
  if (
    wantTypos &&
    (haveTypos?.enabled !== wantTypos.enabled ||
      !sameList(haveTypos?.disableOnAttributes ?? [], wantTypos.disableOnAttributes ?? [], false))
  ) {
    diff.typoTolerance = wantTypos;
  }
  if (desired.proximityPrecision && current.proximityPrecision !== desired.proximityPrecision) {
    diff.proximityPrecision = desired.proximityPrecision;
  }
  return diff;
}
