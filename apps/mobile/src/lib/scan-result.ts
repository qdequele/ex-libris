import { byPosition, type ReviewSections } from './scan-review';

/** One spine of the drawing: a stand-in for a detected book, not its real look. */
export type BoardSpine = {
  id: string;
  /** Index in the spine palette. */
  tone: number;
  /** Share of the shelf height, 0.62 to 1. */
  height: number;
  /** Width in points, 11 to 19. */
  width: number;
  /** Bouquin is not sure about this one. */
  doubtful: boolean;
};

export type ScanBoard = {
  /** Every distinct book seen (duplicates across photos count once). */
  found: number;
  /** "Prêts à ranger": matched, not in the library yet, or read clearly outside the catalogue. */
  ready: number;
  /** "À vérifier avec toi": ambiguous, not found or unreadable. */
  toCheck: number;
  /** "Déjà dans ta bibliothèque". */
  owned: number;
  spines: BoardSpine[];
  /** Books not drawn, for "+N". */
  hiddenSpines: number;
};

export const SPINE_TONES = 8;

/** A stable small number from an id, so a book keeps its spine from one render to the next. */
function hash(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** The scan result board, from the review sections, left to right as on the photos. Pure. */
export function scanBoard(sections: ReviewSections, maxSpines: number): ScanBoard {
  const doubtful = [...sections.toClarify, ...sections.notFound, ...sections.unreadable];
  const doubtfulIds = new Set(doubtful.map((entry) => entry.item.id));
  const ready = [...sections.found, ...sections.outsideCatalogue];
  const all = [...ready, ...sections.owned, ...doubtful].sort((a, b) => byPosition(a.item, b.item));
  const spines = all.slice(0, Math.max(0, maxSpines)).map(({ item }) => {
    const h = hash(item.id);
    return {
      id: item.id,
      tone: h % SPINE_TONES,
      height: 0.62 + ((h >>> 3) % 39) / 100,
      width: 11 + ((h >>> 9) % 9),
      doubtful: doubtfulIds.has(item.id),
    };
  });
  return {
    found: all.length,
    ready: ready.length,
    toCheck: doubtful.length,
    owned: sections.owned.length,
    spines,
    hiddenSpines: all.length - spines.length,
  };
}
