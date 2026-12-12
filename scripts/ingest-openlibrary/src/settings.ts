import { LIBRARY_SETTINGS } from '@exlibris/shared';
import type { Settings } from 'meilisearch';

export const POPULARITY_RULE = 'popularity:desc';
/**
 * Right after popularity: popularity is the work's, so among the editions of one work this rule
 * decides before proximity. Otherwise « 1984 orwell » showed a self-published "1984 - George
 * Orwell" instead of the Folio edition, its title holding both words. A query in another
 * language still gets its own edition: the `words` rule comes first.
 */
export const EDITION_SCORE_RULE = 'edition_score:desc';

/** Settings of the catalogue index (`BOOKS_INDEX`). `rankingRules` is derived from the instance's defaults. */
export const BOOKS_SETTINGS = {
  // ISBNs are found with a filter, not by the text search: 35 million unique numbers would
  // weigh on the word index for a lookup that is always exact (the app filters an ISBN query).
  searchableAttributes: ['title', 'subtitle', 'authors'],
  // `id` (the work) for the search-time `distinct` that keeps one edition per work; `isbns`
  // for barcode and typed-ISBN lookups. Nothing else filters: every filterable field costs disk.
  filterableAttributes: ['id', 'isbns'],
  // The app's typed search sorts by popularity.
  sortableAttributes: ['popularity'],
  // Typos stay on for titles read by a vision model.
  typoTolerance: { enabled: true, disableOnAttributes: [] },
  // Word-level proximity is the slowest part of indexing tens of millions of documents.
  proximityPrecision: 'byAttribute',
  // Nothing searches facet values; the structure would cover every ISBN.
  facetSearch: false,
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
  const rules = current.filter(
    (rule) => !rule.startsWith('popularity:') && !rule.startsWith('edition_score:'),
  );
  const anchor = rules.includes('typo') ? 'typo' : rules.includes('words') ? 'words' : null;
  const at = anchor ? rules.indexOf(anchor) + 1 : 0;
  return [...rules.slice(0, at), POPULARITY_RULE, EDITION_SCORE_RULE, ...rules.slice(at)];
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
  if (desired.facetSearch !== undefined && current.facetSearch !== desired.facetSearch) {
    diff.facetSearch = desired.facetSearch;
  }
  return diff;
}
