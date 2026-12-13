import type { MatchThresholds } from '@exlibris/shared';
import {
  TARGET_PRECISION,
  TARGET_RECALL,
  totals,
  type PhotoMetrics,
  type Totals,
} from './metrics.ts';
import type { PreparedPhoto, VisionRun } from './run.ts';
import type { SweepResult } from './sweep.ts';

const pct = (value: number) => `${(value * 100).toFixed(1)} %`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

export function photoLine(photo: PreparedPhoto, m: PhotoMetrics): string[] {
  const lines = [
    `${photo.name} [${photo.split}]: ${photo.error ? `ERROR ${photo.error} | ` : ''}` +
      `found ${m.found}/${m.annotated} (${m.foundInCatalogue}/${m.annotatedInCatalogue} in the catalogue), ` +
      `matched ${m.matchedCorrect}/${m.matched} right, ambiguous ${m.ambiguous} ` +
      `(${m.ambiguousWithRight} with the right book), not found ${m.notFound}, unreadable ${m.unreadable}` +
      ` | ${photo.tiles} image(s), ${photo.visionCalls} calls, ` +
      (photo.ocrLines ? `${photo.ocrLines} Apple Vision lines, ` : '') +
      `${photo.inputTokens}+${photo.outputTokens} tokens` +
      (photo.fallbackUsed ? ', fallback used' : ''),
  ];
  if (m.missedInCatalogue.length > 0) {
    lines.push(`  missed (in the catalogue): ${m.missedInCatalogue.join(' | ')}`);
  }
  const offCatalogue = m.missed.filter((title) => !m.missedInCatalogue.includes(title));
  if (offCatalogue.length > 0) {
    lines.push(`  not in the catalogue: ${offCatalogue.join(' | ')}`);
  }
  for (const wrong of m.wrong) {
    lines.push(`  WRONG match: read "${wrong.read}" -> "${wrong.matched}"`);
  }
  for (const title of m.wrongPersonal) {
    lines.push(`  personal book that is no book of the photo: "${title}"`);
  }
  return lines;
}

export function totalsLines(total: Totals, photos: readonly PreparedPhoto[]): string[] {
  const sum = (key: 'inputTokens' | 'outputTokens' | 'visionLatencyMs' | 'visionCalls') =>
    photos.reduce((acc, photo) => acc + photo[key], 0);
  const n = Math.max(1, photos.length);
  const mark = (ok: boolean) => (ok ? 'ok' : 'below target');
  return [
    `recall ${pct(total.recall)}, ${pct(total.recallInCatalogue)} of the books the catalogue holds ` +
      `(target ${pct(TARGET_RECALL)}: ${mark(total.recall >= TARGET_RECALL)})`,
    `precision of matched ${pct(total.precision)} (target ${pct(TARGET_PRECISION)}: ` +
      `${mark(total.precision >= TARGET_PRECISION)})`,
    `added with no choice to make: ${pct(total.autoMatched)} of the books from the catalogue, ` +
      `${pct(total.settled)} with the ${total.personal} personal books read outside it ` +
      `(${pct(total.personalPrecision)} of them real books of the photo)`,
    `${total.annotated} books annotated (${total.annotatedInCatalogue} in the catalogue), ` +
      `${total.detected} detected, ${total.matched} matched, ${total.ambiguous} ambiguous, ` +
      `${total.notFound} not found, ${total.unreadable} unreadable`,
    `per photo: ${(sum('visionCalls') / n).toFixed(1)} vision calls, ` +
      `${Math.round(sum('inputTokens') / n)} input + ${Math.round(sum('outputTokens') / n)} output tokens, ` +
      `${seconds(sum('visionLatencyMs') / n)} of model time (≈ ${seconds(sum('visionLatencyMs') / n / 3)} waited, 3 calls at once)`,
  ];
}

export function evaluationReport(
  photos: readonly PreparedPhoto[],
  metrics: readonly PhotoMetrics[],
): { lines: string[]; total: Totals } {
  const lines: string[] = [];
  photos.forEach((photo, i) => lines.push(...photoLine(photo, metrics[i]!)));
  const total = totals(metrics);
  lines.push('', 'Overall:', ...totalsLines(total, photos).map((line) => `  ${line}`));
  return { lines, total };
}

function thresholdsLine(thresholds: Readonly<MatchThresholds>): string {
  return Object.entries(thresholds)
    .map(([key, value]) => `${key}=${value}`)
    .join(' ');
}

function scoredLine(label: string, total: Totals): string {
  return (
    `${label}: precision ${pct(total.precision)}, matched right ${total.matchedCorrect}, ` +
    `no choice ${pct(total.autoMatched)}, recall ${pct(total.recall)} ` +
    `(${pct(total.recallInCatalogue)} in the catalogue)`
  );
}

export function sweepReport(result: SweepResult, photos: number): string[] {
  const lines = [
    `Sweep on ${photos} photo(s): ${result.matched.length} settings of the matched thresholds, ` +
      `then ${result.ambiguous.length} of the ambiguous ones.`,
    scoredLine('current defaults', result.defaults),
    '',
    'Matched thresholds, best 5:',
  ];
  for (const [i, scored] of result.matched.slice(0, 5).entries()) {
    lines.push(
      `  ${scoredLine(`#${i + 1}`, scored.totals)}`,
      `     ${thresholdsLine(scored.thresholds)}`,
    );
  }
  lines.push(
    '',
    scoredLine('Chosen', result.best.totals),
    `  ${thresholdsLine(result.best.thresholds)}`,
  );
  if (!result.reachedTarget) {
    lines.push(
      `  No setting reaches ${pct(TARGET_PRECISION)} precision: look at the wrong matches before tuning further.`,
    );
  }
  lines.push(
    '',
    'Tuned on these photos only: check the chosen thresholds once on the held-out photos',
    '(--split holdout --from-vision --thresholds <file>) before putting them in scan-matching.ts.',
  );
  return lines;
}

/** A photo read without a corrected list: what the model read and what it cost, not scored. */
export function readOnlyLine(name: string, run: VisionRun): string {
  if (run.error) return `${name}: ERROR ${run.error}`;
  const unreadable = run.detections.filter((book) => !book.title).length;
  return (
    `${name}: ${run.detections.length} book(s) read, ${unreadable} unreadable | ` +
    `${run.tiles} image(s), ${run.visionCalls} calls, ` +
    (run.ocrLines ? `${run.ocrLines} Apple Vision lines, ` : '') +
    `${run.inputTokens}+${run.outputTokens} tokens, ${seconds(run.wallMs)}`
  );
}
