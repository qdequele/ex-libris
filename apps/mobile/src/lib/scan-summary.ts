import type { CommitScanSessionResult } from '@exlibris/shared';

import { strings } from '../strings';

/**
 * The summary shown after committing a scan: "149 livres ajoutés, dont 6 enregistrés
 * hors catalogue", then the details worth knowing. Pure.
 */
export type ScanSummary = {
  headline: string;
  details: string[];
};

export function scanSummary(
  result: Pick<CommitScanSessionResult, 'added' | 'custom' | 'alreadyOwned' | 'skipped'> & {
    unreadable?: number;
  },
  location: string | null,
): ScanSummary {
  const details: string[] = [];
  if (result.custom > 0) details.push(strings.scanSummary.custom(result.custom));
  if (location && result.added + result.custom > 0) {
    details.push(strings.scanSummary.location(location));
  }
  if (result.alreadyOwned > 0) details.push(strings.scanSummary.alreadyOwned(result.alreadyOwned));
  if (result.skipped > 0) details.push(strings.scanSummary.skipped(result.skipped));
  if (result.unreadable && result.unreadable > 0) {
    details.push(strings.scanSummary.unreadable(result.unreadable));
  }
  return { headline: strings.scanSummary.headline(result.added + result.custom), details };
}
