/**
 * pnpm eval:scan [dir] [options]: runs the scan pipeline on annotated shelf photos and reports
 * recall, precision and cost; tunes the matching thresholds; drafts annotations. See README.md.
 */
import { DEFAULT_MATCH_THRESHOLDS, type MatchThresholds } from '@exlibris/shared';
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { listPhotos, splitOf } from './annotations.ts';
import { DRAFT_MODEL, draftAnnotation } from './draft.ts';
import { pullScans } from './pull.ts';
import { resolvePhoto, type ResolveStats, type Resolutions } from './resolve.ts';
import { loadEnv } from './env.ts';
import { WHOLE_PHOTO_MAX_SIDE } from './images.ts';
import { evaluationReport, readOnlyLine, sweepReport } from './report.ts';
import {
  createContext,
  detectPhoto,
  phoneOcr,
  preparePhoto,
  resolveModels,
  runVariant,
  scorePrepared,
  type CacheMode,
  type PreparedPhoto,
} from './run.ts';
import { parseThresholds, sweep } from './sweep.ts';

const DEFAULT_DIR = fileURLToPath(new URL('../../../eval/shelves', import.meta.url));
const SCANS_DIR = fileURLToPath(new URL('../../../eval/scans', import.meta.url));
const LINKED_REF = fileURLToPath(new URL('../../../supabase/.temp/project-ref', import.meta.url));

/** The project `supabase link` recorded on this machine. */
function linkedProjectRef(): string {
  try {
    return readFileSync(LINKED_REF, 'utf8').trim();
  } catch {
    throw new Error('No linked Supabase project: run `supabase link` first');
  }
}

const USAGE = `Usage: pnpm eval:scan [dir] [options]

  dir                     photos and their annotations (default eval/shelves)

Vision
  --model <id>            the model to measure (alone: no fallback unless --fallback is given)
  --fallback <id|none>    the model tried when the first one fails
  --provider fixture      canned answers, no key (dry run)
  --save-vision           save every model answer (in <dir>/.cache/vision, or --cache)
  --from-vision           replay the saved answers: no key, no call, no cost
  --from-scan             take what the app's scan read (<name>.scan.json of --pull-scans): only
                          the matching runs again
  --cache <dir>           where answers are saved
  --whole-photo           send the whole photo, reduced to ${WHOLE_PHOTO_MAX_SIDE} px, in one call
                          instead of the app's tiles
  --apple-ocr             give the model the text Apple Vision reads on the photo (macOS; the
                          text is kept in <dir>/.cache/ocr)
  --phone-ocr             give the model the text the phone read during the real scan
                          (<name>.scan.json of --pull-scans)
  --mistral-ocr           give the model the text Mistral's OCR reads (AI Gateway; kept in
                          <dir>/.cache/ocr)

Photos
  --split train|holdout|all   tuning photos, held-out photos (a third, by name), or all (default)

Model in the loop
  --resolve <model>       for the books the matching leaves unsettled, a model picks the work
                          among the hits, or none (text only; answers saved per prompt)
  --resolve-queries       let it ask for other searches first
  --resolve-prompt <file> other instructions for the pick (a text file)

Matching
  --thresholds <file.json>    score with these thresholds (any subset; defaults for the rest)
  --sweep                     try a grid of thresholds and pick the best (with --from-vision)
  --write-thresholds <file>   with --sweep: write the chosen thresholds there

Real scans
  --pull-scans            copy every scan of the linked Supabase project (photos, text read on the
                          phone, readings, the user's decisions) into eval/scans, or [dir]

Annotations
  --draft-annotations     for each photo without <name>.json, write <name>.draft.json to correct
                          (model ${DRAFT_MODEL} unless --model; answers are saved)
  --force                 redo existing drafts

  --json <file>           write the full report
`;

function fail(message: string): never {
  throw new Error(message);
}

function parse(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      model: { type: 'string' },
      fallback: { type: 'string' },
      provider: { type: 'string' },
      'save-vision': { type: 'boolean', default: false },
      'from-vision': { type: 'boolean', default: false },
      'from-scan': { type: 'boolean', default: false },
      cache: { type: 'string' },
      'whole-photo': { type: 'boolean', default: false },
      'apple-ocr': { type: 'boolean', default: false },
      'phone-ocr': { type: 'boolean', default: false },
      'mistral-ocr': { type: 'boolean', default: false },
      split: { type: 'string', default: 'all' },
      thresholds: { type: 'string' },
      sweep: { type: 'boolean', default: false },
      'write-thresholds': { type: 'string' },
      'draft-annotations': { type: 'boolean', default: false },
      resolve: { type: 'string' },
      'resolve-queries': { type: 'boolean', default: false },
      'resolve-prompt': { type: 'string' },
      'pull-scans': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      json: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (positionals.length > 1) fail('One photo directory at most');
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const at = (path: string | undefined) => (path ? resolve(cwd, path) : undefined);
  const dir = at(positionals[0]) ?? (values['pull-scans'] ? SCANS_DIR : DEFAULT_DIR);
  const provider = values.provider ?? 'openai-compatible';
  if (provider !== 'openai-compatible' && provider !== 'fixture') {
    fail(`Unknown provider "${provider}" (fixture or openai-compatible)`);
  }
  if (values['save-vision'] && values['from-vision']) {
    fail('--save-vision and --from-vision exclude each other');
  }
  if (!['train', 'holdout', 'all'].includes(values.split)) {
    fail(`Unknown split "${values.split}" (train, holdout or all)`);
  }
  if (
    [values['apple-ocr'], values['phone-ocr'], values['mistral-ocr']].filter(Boolean).length > 1
  ) {
    fail('--apple-ocr, --phone-ocr and --mistral-ocr exclude each other');
  }
  if ((values['resolve-queries'] || values['resolve-prompt']) && !values.resolve) {
    fail('--resolve-queries and --resolve-prompt need --resolve <model>');
  }
  if (values['write-thresholds'] && !values.sweep) fail('--write-thresholds needs --sweep');
  if (values.sweep && values.thresholds) fail('--sweep chooses the thresholds: drop --thresholds');
  const draft = values['draft-annotations'];
  const cacheMode: CacheMode = values['from-vision']
    ? 'replay'
    : values['save-vision'] || draft
      ? 'save'
      : 'off';
  return {
    help: values.help,
    resolve: values.resolve,
    resolveQueries: values['resolve-queries'],
    resolvePrompt: at(values['resolve-prompt']),
    pullScans: values['pull-scans'],
    dir,
    provider: provider as 'openai-compatible' | 'fixture',
    model: values.model ?? (draft && provider !== 'fixture' ? DRAFT_MODEL : undefined),
    fallback: values.fallback,
    cacheDir: at(values.cache) ?? join(dir, '.cache', 'vision'),
    cacheMode,
    layout: values['whole-photo'] ? ('whole' as const) : ('tiles' as const),
    ocr: values['mistral-ocr']
      ? ('mistral' as const)
      : values['phone-ocr']
        ? ('phone' as const)
        : values['apple-ocr']
          ? ('apple' as const)
          : ('none' as const),
    ocrCacheDir: join(dir, '.cache', 'ocr'),
    source: values['from-scan'] ? ('scan' as const) : ('vision' as const),
    split: values.split as 'train' | 'holdout' | 'all',
    thresholdsPath: at(values.thresholds),
    sweep: values.sweep,
    writeThresholds: at(values['write-thresholds']),
    draft,
    force: values.force,
    jsonPath: at(values.json),
  };
}

async function main() {
  const args = parse(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (args.pullScans) {
    await pullScans({ dir: args.dir, projectRef: linkedProjectRef() });
    return;
  }
  const env = loadEnv();
  const models = resolveModels(env, args.provider, args.model, args.fallback);
  const context = createContext(env, {
    provider: args.provider,
    model: models.model,
    fallbackModel: models.fallbackModel,
    cacheDir: args.cacheDir,
    cacheMode: args.cacheMode,
    layout: args.layout,
    ocr: args.ocr,
    ocrCacheDir: args.ocrCacheDir,
    source: args.source,
  });
  const photos = await listPhotos(args.dir);
  const vision =
    `${models.model}${models.fallbackModel ? ` (fallback ${models.fallbackModel})` : ''}, ` +
    `${runVariant(args)}, ` +
    { off: 'live', save: 'live, answers saved', replay: 'saved answers replayed' }[args.cacheMode];

  if (args.draft) {
    const todo = photos.filter((photo) => !photo.annotation);
    console.log(`${todo.length} photo(s) without annotation in ${args.dir}, vision: ${vision}\n`);
    let failed = false;
    for (const photo of todo) {
      const result = await draftAnnotation(context, photo, args.force);
      if (result.skipped) console.log(`${photo.name}: draft already there (--force to redo)`);
      else if (result.error) {
        failed = true;
        console.log(`${photo.name}: ERROR ${result.error}`);
      } else {
        console.log(
          `${photo.name}: ${result.books} book(s), ${result.unreadable} unreadable -> ${result.path}`,
        );
      }
    }
    if (todo.length > 0) {
      console.log('\nCheck each draft against its photo, then rename it <name>.json.');
    }
    if (failed) process.exitCode = 1;
    return;
  }

  const inSplit = photos.filter(
    (photo) => args.split === 'all' || splitOf(photo.name) === args.split,
  );
  const annotated = inSplit.flatMap((photo) =>
    photo.annotation ? [{ ...photo, annotation: photo.annotation }] : [],
  );
  const unannotated = inSplit.filter((photo) => !photo.annotation);

  // Photos without a corrected list are read and their answers saved, so that scoring them once
  // the list exists costs nothing; they are not scored now.
  if (args.cacheMode === 'save' && unannotated.length > 0) {
    console.log(
      `${unannotated.length} photo(s) without a corrected list (split ${args.split}): read and ` +
        `saved, not scored\nvision: ${vision}\n`,
    );
    let failed = false;
    for (const photo of unannotated) {
      const run = await detectPhoto(context, photo);
      failed ||= Boolean(run.error);
      console.log(readOnlyLine(photo.name, run));
    }
    console.log(
      '\nTo score them: correct <name>.draft.json against the photo, rename it <name>.json, then ' +
        'run the same command with --from-vision instead of --save-vision (no call, no cost).\n',
    );
    if (failed) process.exitCode = 1;
    if (annotated.length === 0) return;
  }
  if (annotated.length === 0) {
    fail(
      `No annotated photo${args.split === 'all' ? '' : ` in the ${args.split} split`} in ${args.dir} ` +
        '(<name>.jpg + <name>.json, see README.md; --draft-annotations writes drafts; ' +
        '--save-vision reads and saves photos without one)',
    );
  }
  console.log(
    `${annotated.length} photo(s) (split ${args.split}` +
      `${unannotated.length && args.cacheMode !== 'save' ? `, ${unannotated.length} without annotation skipped` : ''}) ` +
      `from ${args.dir}\nvision: ${vision}\n` +
      `catalogue: ${context.catalogueLabel}\n`,
  );

  const prepared: PreparedPhoto[] = [];
  for (const photo of annotated) {
    prepared.push(await preparePhoto(context, photo));
  }

  let thresholds: MatchThresholds = { ...DEFAULT_MATCH_THRESHOLDS };
  if (args.thresholdsPath) {
    thresholds = parseThresholds(JSON.parse(await readFile(args.thresholdsPath, 'utf8')));
  }

  if (args.sweep) {
    if (args.cacheMode !== 'replay') {
      console.log('(tip: --from-vision replays saved answers, so a sweep costs nothing)\n');
    }
    const usable = prepared.filter((photo) => !photo.error);
    const result = sweep(usable);
    console.log(sweepReport(result, usable.length).join('\n'));
    if (args.writeThresholds) {
      await writeFile(args.writeThresholds, `${JSON.stringify(result.best.thresholds, null, 2)}\n`);
      console.log(`\nThresholds written to ${args.writeThresholds}`);
    }
    if (args.jsonPath) {
      await writeFile(
        args.jsonPath,
        JSON.stringify(
          {
            model: models,
            variant: runVariant(args),
            split: args.split,
            defaults: result.defaults,
            best: result.best,
            reachedTarget: result.reachedTarget,
            matched: result.matched.slice(0, 50),
            ambiguous: result.ambiguous,
          },
          null,
          2,
        ),
      );
    }
  } else {
    let resolutions: Resolutions[] | undefined;
    if (args.resolve) {
      const instructions = args.resolvePrompt
        ? await readFile(args.resolvePrompt, 'utf8')
        : undefined;
      const stats: ResolveStats = {
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        asked: 0,
        picked: 0,
        sure: 0,
      };
      resolutions = [];
      for (const [i, photo] of prepared.entries()) {
        // The phone's text, for the nearby text: absent for photos that are not pulled scans.
        const lines = await phoneOcr(annotated[i]!).catch(() => []);
        resolutions.push(
          await resolvePhoto(
            context,
            photo,
            {
              model: args.resolve,
              instructions,
              queries: args.resolveQueries,
              cacheDir: args.cacheDir,
              thresholds,
              lines,
            },
            stats,
          ),
        );
      }
      console.log(
        `model in the loop: ${args.resolve}${args.resolveQueries ? ' with its own searches' : ''}` +
          `${args.resolvePrompt ? `, instructions ${args.resolvePrompt}` : ''}: ${stats.asked} book(s) ` +
          `asked, ${stats.picked} picked (${stats.sure} sure), ${stats.calls} new call(s), ` +
          `${stats.inputTokens} in / ${stats.outputTokens} out tokens\n`,
      );
    }
    const metrics = prepared.map((photo, i) => scorePrepared(photo, thresholds, resolutions?.[i]));
    const { lines, total } = evaluationReport(prepared, metrics);
    console.log(lines.join('\n'));
    console.log(
      `\nThresholds: ${args.thresholdsPath ? args.thresholdsPath : 'the defaults of packages/shared/src/scan-matching.ts'}`,
    );
    if (args.jsonPath) {
      await writeFile(
        args.jsonPath,
        JSON.stringify(
          {
            model: models,
            variant: runVariant(args),
            split: args.split,
            thresholds,
            total,
            photos: prepared.map((photo, i) => ({
              name: photo.name,
              split: photo.split,
              tiles: photo.tiles,
              ocrLines: photo.ocrLines,
              model: photo.model,
              fallbackUsed: photo.fallbackUsed,
              visionCalls: photo.visionCalls,
              inputTokens: photo.inputTokens,
              outputTokens: photo.outputTokens,
              visionLatencyMs: photo.visionLatencyMs,
              error: photo.error,
              metrics: metrics[i],
            })),
          },
          null,
          2,
        ),
      );
    }
  }
  if (args.jsonPath) console.log(`Report written to ${args.jsonPath}`);
  if (prepared.some((photo) => photo.error)) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(`eval:scan: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
