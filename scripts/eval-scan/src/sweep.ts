import { DEFAULT_MATCH_THRESHOLDS, type MatchThresholds } from '@exlibris/shared';
import { z } from 'zod';
import { TARGET_PRECISION, totals, type Totals } from './metrics.ts';
import { scorePrepared, type PreparedPhoto } from './run.ts';

/**
 * Threshold tuning on prepared photos (saved answers, catalogue searched once): no vision call.
 *
 * Two stages, because they act on different outcomes:
 * 1. the `matched` thresholds decide precision and how many books need no choice: keep the
 *    settings with precision ≥ target, and of those the one matching the most books right;
 * 2. the `ambiguous` thresholds then decide how many of the rest still show the right book among
 *    the choices (recall), without touching what is matched.
 * Ties go to the setting closest to the current defaults.
 */
type Grid = Partial<Record<keyof MatchThresholds, readonly number[]>>;

export const MATCHED_GRID: Grid = {
  minTitleSimilarity: [0.75, 0.8, 0.85, 0.9, 0.95],
  minTitleSimilarityWithoutAuthor: [0.88, 0.92, 0.96],
  minRankingScore: [0.3, 0.4, 0.5, 0.6, 0.7],
  minMargin: [0.04, 0.08, 0.12, 0.16, 0.2],
  minMarginWithoutAuthor: [0.1, 0.2, 0.3],
};

export const AMBIGUOUS_GRID: Grid = {
  ambiguousMinTitleSimilarity: [0.4, 0.5, 0.6],
  ambiguousMaxFitGap: [0.25, 0.35, 0.5],
};

/** Every combination of the grid's values, applied on top of `base`. */
export function combinations(base: Readonly<MatchThresholds>, grid: Grid): MatchThresholds[] {
  let result: MatchThresholds[] = [{ ...base }];
  for (const [key, values] of Object.entries(grid) as [keyof MatchThresholds, number[]][]) {
    result = result.flatMap((thresholds) =>
      values.map((value) => ({ ...thresholds, [key]: value })),
    );
  }
  return result;
}

export function evaluate(
  photos: readonly PreparedPhoto[],
  thresholds: Readonly<MatchThresholds>,
): Totals {
  return totals(photos.map((photo) => scorePrepared(photo, thresholds)));
}

/** Relative distance to the defaults, for ties. */
function distance(thresholds: Readonly<MatchThresholds>, grid: Grid): number {
  let total = 0;
  for (const [key, values] of Object.entries(grid) as [keyof MatchThresholds, number[]][]) {
    const range = Math.max(...values) - Math.min(...values) || 1;
    total += Math.abs(thresholds[key] - DEFAULT_MATCH_THRESHOLDS[key]) / range;
  }
  return total;
}

export interface Scored {
  thresholds: MatchThresholds;
  totals: Totals;
}

export interface SweepResult {
  defaults: Totals;
  /** Stage 1, best first (all settings, the ones under the precision target last). */
  matched: Scored[];
  /** Stage 2 on the best stage 1 setting, best first. */
  ambiguous: Scored[];
  best: Scored;
  /** False when no setting reached the precision target. */
  reachedTarget: boolean;
}

export function sweep(
  photos: readonly PreparedPhoto[],
  targetPrecision = TARGET_PRECISION,
): SweepResult {
  const defaults = evaluate(photos, DEFAULT_MATCH_THRESHOLDS);
  const stage1 = combinations(DEFAULT_MATCH_THRESHOLDS, MATCHED_GRID).map((thresholds) => ({
    thresholds,
    totals: evaluate(photos, thresholds),
  }));
  const meets = (scored: Scored) => scored.totals.precision >= targetPrecision;
  stage1.sort(
    (a, b) =>
      Number(meets(b)) - Number(meets(a)) ||
      // Under the target: the most precise first.
      (meets(a) ? 0 : b.totals.precision - a.totals.precision) ||
      b.totals.matchedCorrect - a.totals.matchedCorrect ||
      b.totals.recall - a.totals.recall ||
      distance(a.thresholds, MATCHED_GRID) - distance(b.thresholds, MATCHED_GRID),
  );
  const chosen = stage1[0]!;
  const stage2 = combinations(chosen.thresholds, AMBIGUOUS_GRID).map((thresholds) => ({
    thresholds,
    totals: evaluate(photos, thresholds),
  }));
  const noise = (scored: Scored) => scored.totals.ambiguous - scored.totals.ambiguousWithRight;
  stage2.sort(
    (a, b) =>
      b.totals.recall - a.totals.recall ||
      noise(a) - noise(b) ||
      distance(a.thresholds, AMBIGUOUS_GRID) - distance(b.thresholds, AMBIGUOUS_GRID),
  );
  return {
    defaults,
    matched: stage1,
    ambiguous: stage2,
    best: stage2[0]!,
    reachedTarget: meets(chosen),
  };
}

const ThresholdsFileSchema = z
  .object({
    minTitleSimilarity: z.number(),
    minTitleSimilarityWithoutAuthor: z.number(),
    minRankingScore: z.number(),
    minMargin: z.number(),
    minMarginWithoutAuthor: z.number(),
    minTitleLettersWithoutAuthor: z.number().int(),
    ambiguousMinTitleSimilarity: z.number(),
    ambiguousMaxFitGap: z.number(),
  })
  .partial()
  .strict();

/** A thresholds file (`--thresholds`): any subset of the keys, the defaults for the others. */
export function parseThresholds(json: unknown): MatchThresholds {
  const parsed = ThresholdsFileSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`thresholds file: ${issue?.path.join('.') || '(root)'} ${issue?.message}`);
  }
  return { ...DEFAULT_MATCH_THRESHOLDS, ...parsed.data };
}
