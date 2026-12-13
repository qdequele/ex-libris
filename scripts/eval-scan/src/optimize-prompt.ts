/**
 * pnpm --filter @exlibris/eval-scan exec tsx src/optimize-prompt.ts <dir> --resolve <model>
 *   [--rounds 3] [--writer anthropic/claude-opus-5-5] [--out <dir>] [-- <other eval options>]
 *
 * Improves the model in the loop's instructions automatically: scores the current instructions on
 * the tuning photos (split train), gives the mistakes to a stronger model that rewrites them, keeps
 * the rewrite only if it scores better, and checks the kept one on the held-out photos. Each
 * version is written to <out>/resolve-prompt-<round>.txt with its scores in <out>/rounds.json.
 */
import { RESOLVE_INSTRUCTIONS } from '@exlibris/shared';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_VISION_BASE_URL } from '../../../supabase/functions/_shared/vision/openai-compatible.ts';
import { loadEnv, visionApiKey } from './env.ts';

interface Total {
  annotated: number;
  annotatedInCatalogue: number;
  foundInCatalogue: number;
  matched: number;
  matchedCorrect: number;
  ambiguous: number;
}

interface Report {
  total: Total & Record<string, unknown>;
  photos: {
    name: string;
    metrics: { missedInCatalogue: string[]; wrong: { read: string | null; matched: string }[] };
  }[];
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    resolve: { type: 'string' },
    rounds: { type: 'string', default: '3' },
    writer: { type: 'string', default: 'anthropic/claude-opus-5-5' },
    out: { type: 'string' },
  },
});
const dir = resolve(process.env.INIT_CWD ?? process.cwd(), positionals[0] ?? '.');
const extra = positionals.slice(1);
if (!values.resolve) throw new Error('--resolve <model> is required');
const out = resolve(
  values.out ?? join(dir, '.cache', 'prompts', values.resolve.replace(/\W+/g, '_')),
);
await mkdir(out, { recursive: true });

const cli = new URL('./cli.ts', import.meta.url).pathname;
const tsx = new URL('../node_modules/.bin/tsx', import.meta.url).pathname;
function evaluate(promptPath: string, split: 'train' | 'holdout'): Report {
  const json = join(out, `report-${split}.json`);
  execFileSync(
    tsx,
    [
      cli,
      dir,
      '--resolve',
      values.resolve!,
      '--resolve-prompt',
      promptPath,
      '--split',
      split,
      '--json',
      json,
      ...extra,
    ],
    { stdio: ['ignore', 'ignore', 'inherit'], env: process.env },
  );
  return JSON.parse(readFileSync(json, 'utf8')) as Report;
}

/** Sure picks that are right minus a heavy weight on wrong ones: precision first. */
function score(report: Report): { recall: number; precision: number; value: number } {
  const t = report.total;
  // Right picks over every book on the photos (some matched books were not found by the
  // in-catalogue check, so the catalogue count can be exceeded).
  const recall = t.annotated ? t.matchedCorrect / t.annotated : 0;
  const precision = t.matched ? t.matchedCorrect / t.matched : 1;
  return { recall, precision, value: t.matchedCorrect - 5 * (t.matched - t.matchedCorrect) };
}

async function rewrite(instructions: string, report: Report): Promise<string> {
  const mistakes = report.photos.flatMap((photo) => [
    ...photo.metrics.wrong.map(
      (w) =>
        `WRONG: read "${w.read ?? ''}" was matched to "${w.matched}", which is not on the photo`,
    ),
    ...photo.metrics.missedInCatalogue.map(
      (title) => `MISSED: "${title}" is on the photo and in the catalogue but was not matched`,
    ),
  ]);
  const apiKey = visionApiKey(loadEnv());
  const response = await fetch(`${DEFAULT_VISION_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: values.writer,
      max_completion_tokens: 4096,
      messages: [
        {
          role: 'system',
          content:
            'You improve the instructions of a model that identifies books on a shelf photo by picking, for each book read on a spine, the right catalogue work (Open Library or the BnF) among search results (or none). Wrong picks are much worse than no pick. Keep the instructions general (no titles from the examples), short, and in English. Keep the answer format the user prompt asks for out of them: it is added separately.',
        },
        {
          role: 'user',
          content: `Current instructions:\n<<<\n${instructions}\n>>>\n\nMistakes on the tuning photos (${mistakes.length}):\n${mistakes.slice(0, 80).join('\n')}\n\nWrite the improved instructions only, nothing else.`,
        },
      ],
    }),
  });
  if (!response.ok) throw new Error(`rewrite: HTTP ${response.status}`);
  const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
  return (body.choices?.[0]?.message?.content ?? '').replace(/^<<<\s*|\s*>>>$/g, '').trim();
}

let best = {
  round: 0,
  instructions: RESOLVE_INSTRUCTIONS,
  path: join(out, 'resolve-prompt-0.txt'),
};
await writeFile(best.path, best.instructions);
let bestReport = evaluate(best.path, 'train');
let bestScore = score(bestReport);
const rounds = [{ round: 0, train: bestScore, kept: true }];
console.log(
  `round 0: recall ${(bestScore.recall * 100).toFixed(1)} %, precision ${(bestScore.precision * 100).toFixed(1)} %`,
);
for (let round = 1; round <= Number(values.rounds); round++) {
  const instructions = await rewrite(best.instructions, bestReport);
  const path = join(out, `resolve-prompt-${round}.txt`);
  await writeFile(path, instructions);
  const report = evaluate(path, 'train');
  const result = score(report);
  const kept = result.value > bestScore.value;
  rounds.push({ round, train: result, kept });
  console.log(
    `round ${round}: recall ${(result.recall * 100).toFixed(1)} %, precision ${(result.precision * 100).toFixed(1)} %${kept ? ' (kept)' : ''}`,
  );
  if (kept) {
    best = { round, instructions, path };
    bestReport = report;
    bestScore = result;
  }
}
const holdout = score(evaluate(best.path, 'holdout'));
const holdoutDefault = score(evaluate(join(out, 'resolve-prompt-0.txt'), 'holdout'));
await writeFile(
  join(out, 'rounds.json'),
  JSON.stringify({ rounds, best: best.round, holdout, holdoutDefault }, null, 2),
);
console.log(
  `\nbest: round ${best.round} (${best.path})\nheld-out photos: recall ${(holdout.recall * 100).toFixed(1)} %, precision ${(holdout.precision * 100).toFixed(1)} % ` +
    `(default instructions: ${(holdoutDefault.recall * 100).toFixed(1)} %, ${(holdoutDefault.precision * 100).toFixed(1)} %)`,
);
