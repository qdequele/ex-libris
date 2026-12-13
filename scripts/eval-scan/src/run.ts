import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  DEFAULT_MATCH_THRESHOLDS,
  MATCH_SEARCH_LIMIT,
  buildMatchQueries,
  classifyMatch,
  type CatalogueHit,
  type DetectedBook,
  type MatchThresholds,
  type OcrLine,
  type ScanCandidate,
} from '@exlibris/shared';
import { MeiliClient } from '../../../supabase/functions/_shared/meili.ts';
import {
  detectBooks,
  meiliCatalogue,
  type CatalogueSearch,
} from '../../../supabase/functions/_shared/scan/pipeline.ts';
import { createVisionProvider } from '../../../supabase/functions/_shared/vision/index.ts';
import { DEFAULT_VISION_MODEL } from '../../../supabase/functions/_shared/vision/openai-compatible.ts';
import {
  FIXTURE_MODEL,
  FixtureVision,
} from '../../../supabase/functions/_shared/vision/fixture.ts';
import type { VisionProvider } from '../../../supabase/functions/_shared/vision/types.ts';
import { splitOf, type AnnotatedBook, type ShelfPhoto, type Split } from './annotations.ts';
import { catalogueConfig, visionApiKey, type Env } from './env.ts';
import { appleOcr, ocrForTile } from './apple-ocr.ts';
import { photoImages, wholePhotoImage } from './images.ts';
import { mistralOcr } from './mistral-ocr.ts';
import { isSameBook, scorePhoto, type PhotoMetrics, type PredictedBook } from './metrics.ts';
import type { ScanPhotoRecord } from './pull.ts';
import type { Resolutions } from './resolve.ts';
import { RecordingVision, ReplayVision, fileSha256 } from './vision-cache.ts';

export type CacheMode = 'off' | 'save' | 'replay';

export interface RunOptions {
  provider: 'openai-compatible' | 'fixture';
  /** The model asked for: `--model`, else `VISION_MODEL`, else the functions' default. */
  model: string;
  /** Tried when the model fails; null: none (a model comparison must not mix models). */
  fallbackModel: string | null;
  cacheDir: string;
  cacheMode: CacheMode;
  /** `tiles`: cut as the app does; `whole`: the whole photo, reduced, in one call. */
  layout: 'tiles' | 'whole';
  /**
   * `apple`: Apple Vision's text, read on this Mac, given to the model with each image. `phone`:
   * the text the phone read during the real scan (`<name>.scan.json` of `--pull-scans`).
   * `mistral`: Mistral's OCR through the AI Gateway.
   */
  ocr: 'none' | 'apple' | 'phone' | 'mistral';
  /** Where Apple Vision's text and its compiled tool are kept. */
  ocrCacheDir: string;
  /**
   * `vision`: read the photo with the model. `scan`: take what the app's scan read
   * (`<name>.scan.json` of `--pull-scans`): only the matching runs again.
   */
  source?: 'vision' | 'scan';
}

/** How the photo is sent, as named in the cache and the report: `tiles`, `whole+apple-ocr`… */
export function runVariant(options: Pick<RunOptions, 'layout' | 'ocr'>): string {
  return `${options.layout}${options.ocr === 'none' ? '' : `+${options.ocr}-ocr`}`;
}

export interface RunContext {
  options: RunOptions;
  /** The live provider; null when answers are replayed. */
  vision: VisionProvider | null;
  catalogue: CatalogueSearch;
  catalogueLabel: string;
  /** The AI Gateway key, for Mistral's OCR (null: none set). */
  gatewayKey: string | null;
}

/** Resolves the model and its fallback from the options and the environment. */
export function resolveModels(
  env: Env,
  provider: RunOptions['provider'],
  model: string | undefined,
  fallback: string | undefined,
): { model: string; fallbackModel: string | null } {
  if (provider === 'fixture') return { model: FIXTURE_MODEL, fallbackModel: null };
  if (model) {
    // A model named on the command line is measured alone, unless a fallback is named too.
    return { model, fallbackModel: fallback && fallback !== 'none' ? fallback : null };
  }
  const envFallback = fallback ?? env('VISION_FALLBACK_MODEL');
  return {
    model: env('VISION_MODEL') ?? DEFAULT_VISION_MODEL,
    fallbackModel: envFallback && envFallback !== 'none' ? envFallback : null,
  };
}

export function createContext(env: Env, options: RunOptions): RunContext {
  let vision: VisionProvider | null = null;
  if (options.cacheMode !== 'replay' && options.source !== 'scan') {
    if (options.provider === 'fixture') vision = new FixtureVision();
    else {
      const apiKey = visionApiKey(env);
      if (!apiKey) {
        throw new Error(
          'No AI Gateway key: set GATEWAY_API_KEY in the root .env.local (or export VISION_API_KEY), ' +
            'or pass --provider fixture for a dry run, or --from-vision to replay saved answers',
        );
      }
      const values: Record<string, string> = {
        VISION_PROVIDER: 'openai-compatible',
        VISION_API_KEY: apiKey,
        VISION_MODEL: options.model,
        // Equal to the model: no fallback (see OpenAiCompatibleVision).
        VISION_FALLBACK_MODEL: options.fallbackModel ?? options.model,
      };
      vision = createVisionProvider((name) => values[name] ?? env(name), fetch);
    }
  }
  const config = catalogueConfig(env);
  // A photo's searches go out as one multi-search; a busy catalogue can take longer than the
  // app's 10 s for it, which only matters for the app.
  const meili = new MeiliClient({
    url: config.url,
    apiKey: config.apiKey,
    fetch,
    timeoutMs: 60_000,
  });
  let catalogue = meiliCatalogue(meili);
  let catalogueLabel = config.label;
  const extraUrl = env('EVAL_EXTRA_MEILI_URL');
  const extraKey = env('EVAL_EXTRA_MEILI_KEY');
  if (extraUrl && extraKey) {
    const extra = meiliCatalogue(
      new MeiliClient({ url: extraUrl, apiKey: extraKey, fetch, timeoutMs: 60_000 }),
    );
    catalogue = withBnfWorks(catalogue, extra);
    catalogueLabel += ' + BnF works of EVAL_EXTRA_MEILI_URL';
  }
  return {
    options,
    vision,
    catalogue,
    catalogueLabel,
    gatewayKey: visionApiKey(env) ?? null,
  };
}

/**
 * A catalogue that adds the works only the BnF describes (`BNF…W`) of another catalogue, ranked
 * with the first one's hits by ranking score: what production will answer once they are pushed
 * (`pnpm ingest bnf-push`), measured before.
 */
export function withBnfWorks(main: CatalogueSearch, extra: CatalogueSearch): CatalogueSearch {
  return {
    async search(queries) {
      const [ours, theirs] = await Promise.all([main.search(queries), extra.search(queries)]);
      return ours.map((hits, i) =>
        [...hits, ...(theirs[i] ?? []).filter((hit) => hit.id.startsWith('BNF'))]
          .sort((a, b) => (b._rankingScore ?? 0) - (a._rankingScore ?? 0))
          .slice(0, MATCH_SEARCH_LIMIT),
      );
    },
  };
}

/** The vision provider for one photo: live, live and saved, or replayed. */
export function visionFor(context: RunContext, photo: string, photoSha256: string): VisionProvider {
  const key = {
    dir: context.options.cacheDir,
    model: context.options.model,
    photo,
    photoSha256,
    variant: runVariant(context.options),
  };
  if (context.options.cacheMode === 'replay') return new ReplayVision(key);
  const live = context.vision;
  if (!live) throw new Error('No vision provider');
  return context.options.cacheMode === 'save' ? new RecordingVision(live, key) : live;
}

export interface VisionRun {
  tiles: number;
  /** Lines of text Apple Vision read on the photo (0 without `--apple-ocr`). */
  ocrLines: number;
  model: string | null;
  fallbackUsed: boolean;
  visionCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** Sum of the vision calls' own latencies (3 run at once: the wait is about a third). */
  visionLatencyMs: number;
  /** Time this photo took here (a replay takes no vision time). */
  wallMs: number;
  detections: DetectedBook[];
  error: string | null;
}

/** The text the phone read on a photo during the real scan (`--pull-scans`). */
export async function phoneOcr(photo: ShelfPhoto): Promise<OcrLine[]> {
  const record = await readScanRecord(photo);
  return Array.isArray(record.ocr_lines) ? (record.ocr_lines as OcrLine[]) : [];
}

async function readScanRecord(photo: ShelfPhoto): Promise<ScanPhotoRecord> {
  const path = join(dirname(photo.imagePath), `${photo.name}.scan.json`);
  try {
    return JSON.parse(await readFile(path, 'utf8')) as ScanPhotoRecord;
  } catch {
    throw new Error(`${photo.name}: no ${photo.name}.scan.json (pull the scan with --pull-scans)`);
  }
}

/** The books the app's scan read on a photo (`--pull-scans`). */
export async function scanReadings(photo: ShelfPhoto): Promise<VisionRun> {
  const record = await readScanRecord(photo);
  // Every book read on this photo, the ones also seen on a neighbouring photo included: the
  // annotation lists every book on the photo.
  const detections: DetectedBook[] = record.items.map((item) => ({
    title: item.unreadable ? null : item.raw_title,
    author: item.raw_author,
    confidence: item.confidence ?? 0,
    bbox: (item.bbox as DetectedBook['bbox']) ?? null,
    notes: item.notes,
    partial: false,
    detections: 1,
  }));
  const ocrLines = Array.isArray(record.ocr_lines) ? record.ocr_lines.length : 0;
  return {
    tiles: 1,
    ocrLines,
    model: record.model,
    fallbackUsed: false,
    visionCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    visionLatencyMs: 0,
    wallMs: 0,
    detections,
    error: null,
  };
}

/** Tiling, vision on each tile and merge: the books read on a photo. */
export async function detectPhoto(context: RunContext, photo: ShelfPhoto): Promise<VisionRun> {
  const started = Date.now();
  const { options } = context;
  if (options.source === 'scan') return scanReadings(photo);
  const [images, sha] = await Promise.all([
    options.layout === 'whole'
      ? wholePhotoImage(photo.imagePath).then((image) => [image])
      : photoImages(photo.imagePath).then((cut) => cut.images),
    fileSha256(photo.imagePath),
  ]);
  let ocrLines = 0;
  try {
    // Replayed answers need no text: the prompt is not sent again.
    if (options.ocr !== 'none' && options.cacheMode !== 'replay') {
      const lines =
        options.ocr === 'apple'
          ? await appleOcr(photo.imagePath, photo.name, sha, options.ocrCacheDir)
          : options.ocr === 'mistral'
            ? await mistralOcr({
                photoPath: photo.imagePath,
                photo: photo.name,
                photoSha256: sha,
                cacheDir: options.ocrCacheDir,
                apiKey: context.gatewayKey ?? undefined,
              })
            : await phoneOcr(photo);
      ocrLines = lines.length;
      for (const image of images) image.ocr = ocrForTile(lines, image.tile);
    }
    const { detections, stats } = await detectBooks(
      visionFor(context, photo.name, sha),
      images,
      'shelf',
    );
    return {
      tiles: images.length,
      ocrLines,
      model: stats.model,
      fallbackUsed: stats.fallbackUsed,
      visionCalls: stats.visionCalls,
      inputTokens: stats.usage.inputTokens,
      outputTokens: stats.usage.outputTokens,
      visionLatencyMs: stats.visionLatencyMs,
      wallMs: Date.now() - started,
      detections,
      error: null,
    };
  } catch (error) {
    const stats = (
      error as {
        stats?: { visionCalls: number; usage: { inputTokens: number; outputTokens: number } };
      }
    ).stats;
    return {
      tiles: images.length,
      ocrLines,
      model: null,
      fallbackUsed: false,
      visionCalls: stats?.visionCalls ?? 0,
      inputTokens: stats?.usage.inputTokens ?? 0,
      outputTokens: stats?.usage.outputTokens ?? 0,
      visionLatencyMs: 0,
      wallMs: Date.now() - started,
      detections: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * A photo ready to be scored with any thresholds: what was read, the catalogue hits of each read
 * book (searched once), and which annotated books the catalogue holds.
 */
export interface PreparedPhoto extends VisionRun {
  name: string;
  split: Split;
  books: AnnotatedBook[];
  /** Per detection, the hits of its queries (see `buildMatchQueries`). */
  hits: CatalogueHit[][];
  /** Per annotated book. */
  inCatalogue: boolean[];
}

function asCandidate(hit: CatalogueHit): ScanCandidate {
  return {
    work_id: hit.id,
    title: hit.title,
    subtitle: hit.subtitle,
    authors: hit.authors,
    cover_id: hit.cover_id,
    first_publish_year: hit.first_publish_year,
    editions_count: hit.editions_count,
    score: hit._rankingScore ?? 0,
    title_similarity: 0,
    author_match: null,
  };
}

/** Hits per item, for items that each have zero or more queries, in one multi-search. */
async function searchAll(
  catalogue: CatalogueSearch,
  queries: readonly string[][],
): Promise<CatalogueHit[][]> {
  const hits = await catalogue.search(queries.flat());
  let offset = 0;
  return queries.map((itemQueries) => {
    const itemHits = hits.slice(offset, offset + itemQueries.length).flat();
    offset += itemQueries.length;
    return itemHits;
  });
}

export async function preparePhoto(
  context: RunContext,
  photo: ShelfPhoto & { annotation: NonNullable<ShelfPhoto['annotation']> },
): Promise<PreparedPhoto> {
  const vision = await detectPhoto(context, photo);
  const books = photo.annotation.books;
  const detectionQueries = vision.detections.map((book) => buildMatchQueries(book));
  // Is each annotated book in the catalogue at all? Same queries as the matching, then the same
  // test as the scoring. A `workId` settles it.
  const bookQueries = books.map((book) =>
    book.workId ? [] : buildMatchQueries({ title: book.title, author: book.author ?? null }),
  );
  const all = await searchAll(context.catalogue, [...detectionQueries, ...bookQueries]);
  const hits = all.slice(0, detectionQueries.length);
  const inCatalogue = books.map(
    (book, i) =>
      Boolean(book.workId) ||
      all[detectionQueries.length + i]!.some((hit) => isSameBook(book, asCandidate(hit))),
  );
  return { ...vision, name: photo.name, split: splitOf(photo.name), books, hits, inCatalogue };
}

/** Classifies the read books with `thresholds` and scores the photo. */
export function scorePrepared(
  photo: PreparedPhoto,
  thresholds: Readonly<MatchThresholds> = DEFAULT_MATCH_THRESHOLDS,
  /** The model in the loop's picks (`--resolve`), per detection. */
  resolutions?: Resolutions,
): PhotoMetrics {
  const predicted: PredictedBook[] = photo.detections.map((detection, index) => {
    const match = classifyMatch(detection, photo.hits[index]!, thresholds);
    const pick = resolutions?.get(index);
    const picked = pick?.workId ? photo.hits[index]!.find((hit) => hit.id === pick.workId) : null;
    if (pick && !pick.workId) {
      // The model found no catalogue work that is this book: outside the catalogue.
      return {
        rawTitle: detection.title,
        rawAuthor: detection.author,
        status: 'not_found' as const,
        unreadable: !detection.title,
        confidence: detection.confidence,
        candidates: [],
      };
    }
    if (pick && picked) {
      // Sure: added without asking. Not sure: asked, the pick offered first.
      const others = match.candidates.filter((candidate) => candidate.work_id !== picked.id);
      return {
        rawTitle: detection.title,
        rawAuthor: detection.author,
        status: pick.sure ? ('matched' as const) : ('ambiguous' as const),
        unreadable: false,
        candidates: [asCandidate(picked), ...(pick.sure ? [] : others)].slice(0, 3),
      };
    }
    return {
      rawTitle: detection.title,
      rawAuthor: detection.author,
      status: match.status,
      unreadable: !detection.title,
      confidence: detection.confidence,
      candidates: match.candidates,
    };
  });
  return scorePhoto(photo.books, predicted, photo.inCatalogue);
}
