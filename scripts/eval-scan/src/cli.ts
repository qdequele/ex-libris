/**
 * pnpm eval:scan [dir] [options]: runs the scan pipeline on annotated shelf photos and reports
 * recall, precision and cost; tunes the matching thresholds; drafts annotations. See README.md.
 */
import { DEFAULT_MATCH_THRESHOLDS, type MatchThresholds } from '@exlibris/shared';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { listPhotos, splitOf } from './annotations.ts';
import { DRAFT_MODEL, draftAnnotation } from './draft.ts';
import { loadEnv } from './env.ts';
import { WHOLE_PHOTO_MAX_SIDE } from './images.ts';
import { evaluationReport, readOnlyLine, sweepReport } from './report.ts';
import {
  createContext,
  detectPhoto,
  preparePhoto,
  resolveModels,
  runVariant,
  scorePrepared,
  type CacheMode,
  type PreparedPhoto,
} from './run.ts';
import { parseThresholds, sweep } from './sweep.ts';

const DEFAULT_DIR = fileURLToPath(new URL('../../../eval/shelves', import.meta.url));

const USAGE = `Usage: pnpm eval:scan [dir] [options]

  dir                     photos and their annotations (default eval/shelves)

Vision
  --model <id>            the model to measure (alone: no fallback unless --fallback is given)
  --fallback <id|none>    the model tried when the first one fails
  --provider fixture      canned answers, no key (dry run)
  --save-vision           save every model answer (in <dir>/.cache/vision, or --cache)
  --from-vision           replay the saved answers: no key, no call, no cost
  --cache <dir>           where answers are saved
  --whole-photo           send the whole photo, reduced to ${WHOLE_PHOTO_MAX_SIDE} px, in one call
                          instead of the app's tiles
  --apple-ocr             give the model the text Apple Vision reads on the photo (macOS; the
                          text is kept in <dir>/.cache/ocr)

Photos
  --split train|holdout|all   tuning photos, held-out photos (a third, by name), or all (default)

Matching
  --thresholds <file.json>    score with these thresholds (any subset; defaults for the rest)
  --sweep                     try a grid of thresholds and pick the best (with --from-vision)
  --write-thresholds <file>   with --sweep: write the chosen thresholds there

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
      cache: { type: 'string' },
      'whole-photo': { type: 'boolean', default: false },
      'apple-ocr': { type: 'boolean', default: false },
      split: { type: 'string', default: 'all' },
      thresholds: { type: 'string' },
      sweep: { type: 'boolean', default: false },
      'write-thresholds': { type: 'string' },
      'draft-annotations': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      json: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (positionals.length > 1) fail('One photo directory at most');
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const at = (path: string | undefined) => (path ? resolve(cwd, path) : undefined);
  const dir = at(positionals[0]) ?? DEFAULT_DIR;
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
    dir,
    provider: provider as 'openai-compatible' | 'fixture',
    model: values.model ?? (draft && provider !== 'fixture' ? DRAFT_MODEL : undefined),
    fallback: values.fallback,
    cacheDir: at(values.cache) ?? join(dir, '.cache', 'vision'),
    cacheMode,
    layout: values['whole-photo'] ? ('whole' as const) : ('tiles' as const),
    ocr: values['apple-ocr'] ? ('apple' as const) : ('none' as const),
    ocrCacheDir: join(dir, '.cache', 'ocr'),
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
    const metrics = prepared.map((photo) => scorePrepared(photo, thresholds));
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
