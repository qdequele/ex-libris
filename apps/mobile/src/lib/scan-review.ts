import {
  readWellOutsideCatalogue,
  type BookHit,
  type ScanCandidate,
  type ScanDecision,
  type ScanItem,
} from '@exlibris/shared';

/**
 * The review of a shelf scan (BRIEF §6.5), pure: grouping of the detected items into sections,
 * the decision of each item (the user's, or the default), and the payload of
 * `commit_scan_session`.
 */

/** A work chosen for an item (a candidate, or a catalogue search done by the user). */
export type ChosenWork = {
  workId: string;
  title: string;
  authors: string[];
  coverId: number | null;
};

/** What the user decided for an item, kept on the device until the session is committed. */
export type LocalDecision =
  | { action: 'accepted' }
  | { action: 'skipped' }
  | { action: 'chose_candidate'; work: ChosenWork }
  | { action: 'saved_custom'; title: string; authors: string[] };

export type Decisions = Readonly<Record<string, LocalDecision>>;

export function isUnreadable(item: ScanItem): boolean {
  return item.source === 'vision' && (item.unreadable || item.raw_title === null);
}

/** A spine read clearly that the catalogue does not hold: added as a personal book by default. */
export function isOutsideCatalogue(item: ScanItem): boolean {
  return item.source === 'vision' && readWellOutsideCatalogue(item);
}

export function isAlreadyOwned(item: ScanItem): boolean {
  return item.existing_copy_id !== null && item.match_status === 'matched';
}

/** The decision applied when the user did not touch the item. */
export function defaultDecision(item: ScanItem): LocalDecision {
  if (item.source === 'manual') {
    // Added by hand on purpose: kept, as a custom book when nothing better is known.
    return item.raw_title
      ? { action: 'saved_custom', title: item.raw_title, authors: authorsOf(item.raw_author) }
      : { action: 'skipped' };
  }
  if (item.duplicate_of_item_id !== null) return { action: 'skipped' };
  if (isUnreadable(item)) return { action: 'skipped' };
  if (item.match_status === 'matched' && item.proposed_work_id !== null && !isAlreadyOwned(item)) {
    return { action: 'accepted' };
  }
  if (isOutsideCatalogue(item)) {
    return {
      action: 'saved_custom',
      title: item.raw_title!.trim(),
      authors: authorsOf(item.raw_author),
    };
  }
  return { action: 'skipped' };
}

export function effectiveDecision(item: ScanItem, decisions: Decisions): LocalDecision {
  return decisions[item.id] ?? defaultDecision(item);
}

/** Splits "A, B" or "A & B" into authors. */
export function authorsOf(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(/\s*(?:,|;|&|\bet\b|\band\b)\s*/i)
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

export function chosenWorkFromCandidate(candidate: ScanCandidate): ChosenWork {
  return {
    workId: candidate.work_id,
    title: candidate.title,
    authors: candidate.authors,
    coverId: candidate.cover_id,
  };
}

/** A catalogue search result chosen for an item. */
export function workFromHit(hit: BookHit): ChosenWork {
  return { workId: hit.id, title: hit.title, authors: hit.authors, coverId: hit.cover_id };
}

/** The work an item will add, if any (for its cover and title in the lists). */
export function workOf(item: ScanItem, decision: LocalDecision): ChosenWork | null {
  if (decision.action === 'chose_candidate') return decision.work;
  if (decision.action === 'accepted' || decision.action === 'skipped') {
    const proposed = item.candidates.find((c) => c.work_id === item.proposed_work_id);
    const best = proposed ?? (item.match_status === 'matched' ? item.candidates[0] : undefined);
    return best ? chosenWorkFromCandidate(best) : null;
  }
  return null;
}

/** True when the decision adds a copy to the library. */
export function addsCopy(decision: LocalDecision): boolean {
  return decision.action !== 'skipped';
}

// ---------------------------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------------------------

/** An item and the duplicates collapsed into it (the same book on another photo). */
export type ReviewEntry = {
  item: ScanItem;
  duplicates: ScanItem[];
  decision: LocalDecision;
};

export type ReviewSections = {
  /** Matched works not in the library yet, plus the books added by hand. Checked by default. */
  found: ReviewEntry[];
  /** "Déjà dans ta bibliothèque": matched works the household already has. Unchecked. */
  owned: ReviewEntry[];
  /** "À préciser": ambiguous matches. */
  toClarify: ReviewEntry[];
  /** "Hors catalogue": spines read clearly that the catalogue lacks. Checked (personal books). */
  outsideCatalogue: ReviewEntry[];
  /** "Non trouvés": readable spines with no credible match. */
  notFound: ReviewEntry[];
  /** Spines seen but not readable ("3 tranches illisibles"). */
  unreadable: ReviewEntry[];
  /** Duplicates collapsed into another item. */
  duplicateCount: number;
};

/** Left to right on a photo, photos in their order, manual items last. */
export function byPosition(a: ScanItem, b: ScanItem): number {
  // Left to right on a photo, photos in their order, manual items last.
  if (a.photo_id !== b.photo_id) return a.created_at.localeCompare(b.created_at);
  const ax = a.bbox?.[0] ?? Number.POSITIVE_INFINITY;
  const bx = b.bbox?.[0] ?? Number.POSITIVE_INFINITY;
  return ax !== bx ? ax - bx : a.created_at.localeCompare(b.created_at);
}

/**
 * Groups the items of a session. An item already resolved by a previous commit is left out.
 * A user decision moves an item: an ambiguous or not-found item resolved by hand stays in its
 * section (so the user sees what they settled), shown with its new decision.
 */
export function groupReviewItems(items: readonly ScanItem[], decisions: Decisions): ReviewSections {
  const open = items.filter((item) => item.resolution === null);
  const ids = new Set(open.map((item) => item.id));
  const duplicatesOf = new Map<string, ScanItem[]>();
  const canonical: ScanItem[] = [];

  for (const item of open) {
    const original = item.duplicate_of_item_id;
    if (original !== null && ids.has(original) && original !== item.id) {
      const list = duplicatesOf.get(original) ?? [];
      list.push(item);
      duplicatesOf.set(original, list);
    } else {
      canonical.push(item);
    }
  }

  const sections: ReviewSections = {
    found: [],
    owned: [],
    toClarify: [],
    outsideCatalogue: [],
    notFound: [],
    unreadable: [],
    duplicateCount: open.length - canonical.length,
  };

  for (const item of [...canonical].sort(byPosition)) {
    const entry: ReviewEntry = {
      item,
      duplicates: duplicatesOf.get(item.id) ?? [],
      decision: effectiveDecision(item, decisions),
    };
    if (item.source === 'manual') sections.found.push(entry);
    else if (isUnreadable(item)) sections.unreadable.push(entry);
    else if (item.match_status === 'ambiguous') sections.toClarify.push(entry);
    else if (item.match_status === 'matched' && isAlreadyOwned(item)) sections.owned.push(entry);
    else if (item.match_status === 'matched') sections.found.push(entry);
    else if (isOutsideCatalogue(item)) sections.outsideCatalogue.push(entry);
    else sections.notFound.push(entry);
  }
  return sections;
}

export type ReviewCounts = {
  /** Copies the commit will create. */
  toAdd: number;
  /** Ambiguous items the user has not settled (they will be ignored). */
  unsettled: number;
};

export function reviewCounts(sections: ReviewSections, decisions: Decisions): ReviewCounts {
  const all = [
    ...sections.found,
    ...sections.owned,
    ...sections.toClarify,
    ...sections.outsideCatalogue,
    ...sections.notFound,
    ...sections.unreadable,
  ];
  return {
    toAdd: all.filter((entry) => addsCopy(entry.decision)).length,
    unsettled: sections.toClarify.filter((entry) => decisions[entry.item.id] === undefined).length,
  };
}

/** The item a bbox tap should open: a duplicate leads to the entry it is collapsed into. */
export function canonicalItemId(items: readonly ScanItem[], itemId: string): string {
  const item = items.find((i) => i.id === itemId);
  const original = item?.duplicate_of_item_id;
  return original && items.some((i) => i.id === original) ? original : itemId;
}

// ---------------------------------------------------------------------------------------------
// commit_scan_session payload
// ---------------------------------------------------------------------------------------------

/** Positive cover ids only (the RPC rejects 0 and negatives). */
function coverIdOrNull(coverId: number | null): number | null {
  return coverId !== null && Number.isInteger(coverId) && coverId > 0 ? coverId : null;
}

export function toScanDecision(item: ScanItem, decision: LocalDecision): ScanDecision {
  switch (decision.action) {
    case 'accepted':
      // `accepted` needs a proposed work; anything else is resolved by its default (skip).
      if (item.match_status === 'matched' && item.proposed_work_id !== null) {
        return { item_id: item.id, action: 'accepted' };
      }
      return { item_id: item.id, action: 'skipped' };
    case 'chose_candidate':
      return {
        item_id: item.id,
        action: 'chose_candidate',
        work_id: decision.work.workId,
        // Always sent: required when the work is not among the item's candidates.
        title: decision.work.title,
        authors: decision.work.authors,
        cover_id: coverIdOrNull(decision.work.coverId),
      };
    case 'saved_custom': {
      const title = decision.title.trim();
      if (title === '') return { item_id: item.id, action: 'skipped' };
      return {
        item_id: item.id,
        action: 'saved_custom',
        title: title.slice(0, 500),
        authors: decision.authors.map((a) => a.trim()).filter((a) => a !== ''),
      };
    }
    case 'skipped':
      return { item_id: item.id, action: 'skipped' };
  }
}

/**
 * One decision per open item of the session (duplicates and unreadable spines are skipped
 * unless the user decided otherwise). Resolved items are left out: the RPC keeps them as they are.
 */
export function buildDecisionsPayload(
  items: readonly ScanItem[],
  decisions: Decisions,
): ScanDecision[] {
  return items
    .filter((item) => item.resolution === null)
    .map((item) => toScanDecision(item, effectiveDecision(item, decisions)));
}

/** The session location: trimmed, null when empty, at most 200 characters (database rule). */
export function cleanLocation(value: string): string | null {
  const location = value.trim().replace(/\s+/g, ' ');
  return location === '' ? null : location.slice(0, 200);
}
