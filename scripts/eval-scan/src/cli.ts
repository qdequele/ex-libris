/**
 * pnpm eval:scan [dir] [--provider fixture|openai-compatible] [--json report.json]
 *
 * Runs the scan pipeline on annotated shelf photos and reports recall, precision, ambiguous /
 * not found / unreadable counts, tokens and latency. See README.md.
 */
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAnnotatedPhotos } from './annotations.ts';
import { TARGET_PRECISION, TARGET_RECALL, totals } from './metrics.ts';
import { createContext, loadEnv, runPhoto, type PhotoRun } from './run.ts';

const DEFAULT_DIR = fileURLToPath(new URL('../../../eval/shelves', import.meta.url));

function parseArgs(argv: string[]) {
  let dir = DEFAULT_DIR;
  let provider: string | undefined;
  let jsonPath: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--provider') provider = argv[++i];
    else if (arg === '--json') jsonPath = argv[++i];
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: pnpm eval:scan [dir] [--provider fixture|openai-compatible] [--json report.json]',
      );
      process.exit(0);
    } else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`);
    else dir = resolve(process.env.INIT_CWD ?? process.cwd(), arg);
  }
  return { dir, provider, jsonPath };
}

const pct = (value: number) => `${(value * 100).toFixed(1)} %`;

async function main() {
  const { dir, provider, jsonPath } = parseArgs(process.argv.slice(2));
  const photos = await loadAnnotatedPhotos(dir);
  const context = createContext(loadEnv(), provider);
  console.log(`${photos.length} photo(s) from ${dir}, vision: ${context.vision.name}\n`);

  const runs: PhotoRun[] = [];
  for (const photo of photos) {
    const run = await runPhoto(context, photo);
    runs.push(run);
    const m = run.metrics;
    console.log(
      `${run.name}: ${run.error ? `ERROR ${run.error}` : ''}` +
        `found ${m.found}/${m.annotated}, matched ${m.matchedCorrect}/${m.matched} right, ` +
        `ambiguous ${m.ambiguous} (${m.ambiguousWithRight} with the right book), not found ${m.notFound}, ` +
        `unreadable ${m.unreadable} | ${run.tiles} image(s), ${run.visionCalls} calls, ` +
        `${run.inputTokens}+${run.outputTokens} tokens, ${(run.latencyMs / 1000).toFixed(1)} s` +
        (run.fallbackUsed ? ', fallback used' : ''),
    );
    if (m.missed.length > 0) console.log(`  missed: ${m.missed.join(' | ')}`);
    for (const wrong of m.wrong)
      console.log(`  wrong match: read "${wrong.read}" -> "${wrong.matched}"`);
  }

  const total = totals(runs.map((run) => run.metrics));
  const tokensIn = runs.reduce((sum, run) => sum + run.inputTokens, 0);
  const tokensOut = runs.reduce((sum, run) => sum + run.outputTokens, 0);
  const latency = runs.reduce((sum, run) => sum + run.latencyMs, 0);
  console.log(
    `\nOverall: recall ${pct(total.recall)} (target ${pct(TARGET_RECALL)}), ` +
      `precision of matched ${pct(total.precision)} (target ${pct(TARGET_PRECISION)})`,
  );
  console.log(
    `  ${total.annotated} books annotated, ${total.detected} detected, ${total.matched} matched, ` +
      `${total.ambiguous} ambiguous, ${total.notFound} not found, ${total.unreadable} unreadable`,
  );
  console.log(
    `  tokens ${tokensIn} in + ${tokensOut} out (${Math.round((tokensIn + tokensOut) / runs.length)} per photo), ` +
      `latency ${(latency / runs.length / 1000).toFixed(1)} s per photo`,
  );
  console.log(
    '  Thresholds are not calibrated yet: tune the constants of packages/shared/src/scan-matching.ts.',
  );

  if (jsonPath) {
    await writeFile(
      resolve(process.env.INIT_CWD ?? process.cwd(), jsonPath),
      JSON.stringify({ total, runs }, null, 2),
    );
    console.log(`Report written to ${jsonPath}`);
  }
  if (runs.some((run) => run.error)) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(`eval:scan: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
