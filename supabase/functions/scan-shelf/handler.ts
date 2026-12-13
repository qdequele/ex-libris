import {
  OcrLinesSchema,
  classifyMatch,
  type MatchResult,
  SCANS_BUCKET,
  ScanShelfRequestSchema,
  ocrForTile,
  type OcrLine,
  type ScanShelfResponse,
  type TileRect,
} from '@exlibris/shared';
import { HttpError } from '../_shared/errors.ts';
import { json, readBody, type Handler } from '../_shared/http.ts';
import {
  detectBooks,
  searchBooks,
  toScanItems,
  type CatalogueSearch,
  type PipelineImage,
  type VisionStats,
} from '../_shared/scan/pipeline.ts';
import {
  bearerToken,
  downloadObject,
  getUser,
  restSelect,
  rpc,
  type SupabaseConfig,
} from '../_shared/supabase.ts';
import { gatewayChat, resolveMatches, type ResolveUsage } from '../_shared/scan/resolve.ts';
import { VisionError, type VisionProvider } from '../_shared/vision/types.ts';

/** A photo stuck in `processing` for longer than this can be claimed again. */
export const STALE_PROCESSING_SECONDS = 300;

export interface ScanShelfDeps {
  supabase: SupabaseConfig & { serviceRoleKey: string };
  vision: VisionProvider;
  catalogue: CatalogueSearch;
  /** The model in the loop for the books the matching leaves unsettled; null: off. */
  resolve: { model: string; apiKey: string; baseUrl?: string; fetch: typeof fetch } | null;
  /** Keeps the worker alive for the background processing (`EdgeRuntime.waitUntil`). */
  waitUntil: (promise: Promise<unknown>) => void;
}

interface ClaimedPhoto {
  id: string;
  session_id: string;
  household_id: string;
  storage_path: string;
  tiles: TileRect[];
  width: number | null;
  height: number | null;
}

type ClaimResult =
  | { outcome: 'claimed'; status: 'processing'; run_id: string; photo: ClaimedPhoto }
  | { outcome: 'already_processing'; status: 'processing'; run_id: string | null }
  | { outcome: 'already_done'; status: 'done' }
  | { outcome: 'session_closed'; status: string }
  | { outcome: 'not_found' };

/**
 * POST /functions/v1/scan-shelf `{ photoId, force? }` (ScanShelfRequestSchema).
 * Checks with the caller's token that the photo is theirs (RLS), claims it, answers 202 and
 * analyses it in the background; progress is read on `scan_photos.status` / `scan_items`.
 */
export function createScanShelfHandler(deps: ScanShelfDeps): Handler {
  return async (request) => {
    const accessToken = bearerToken(request);
    await getUser(deps.supabase, accessToken);
    const { photoId, force } = await readBody(request, ScanShelfRequestSchema);

    const visible = await restSelect<{ id: string }>(
      deps.supabase,
      `scan_photos?id=eq.${photoId}&select=id`,
      { accessToken },
    );
    if (visible.length === 0) throw new HttpError(404, 'not_found', 'Scan photo not found');

    const claim = await rpc<ClaimResult>(
      deps.supabase,
      'scan_photo_claim',
      { p_photo_id: photoId, p_force: force ?? false, p_stale_seconds: STALE_PROCESSING_SECONDS },
      'service_role',
    );
    switch (claim.outcome) {
      case 'not_found':
        throw new HttpError(404, 'not_found', 'Scan photo not found');
      case 'session_closed':
        throw new HttpError(409, 'session_closed', 'The scan session is completed or cancelled');
      case 'already_processing':
        return json({
          photoId,
          outcome: 'already_processing',
          status: 'processing',
          runId: null,
        } satisfies ScanShelfResponse);
      case 'already_done':
        return json({
          photoId,
          outcome: 'already_done',
          status: 'done',
          runId: null,
        } satisfies ScanShelfResponse);
      case 'claimed':
        deps.waitUntil(processPhoto(deps, claim.photo, claim.run_id));
        return json(
          {
            photoId,
            outcome: 'started',
            status: 'processing',
            runId: claim.run_id,
          } satisfies ScanShelfResponse,
          202,
        );
    }
  };
}

/** Error messages stored on the photo (shown in the app): never internal details. */
function publicMessage(error: unknown): string {
  if (error instanceof VisionError) return error.message;
  if (error instanceof HttpError) return error.message;
  return 'Internal error';
}

/** Downloads, analyses and matches a claimed photo, then completes or fails it. Never throws. */
export async function processPhoto(
  deps: Pick<ScanShelfDeps, 'supabase' | 'vision' | 'catalogue'> &
    Partial<Pick<ScanShelfDeps, 'resolve'>>,
  photo: ClaimedPhoto,
  runId: string,
): Promise<void> {
  const started = Date.now();
  let stats: VisionStats | null = null;
  const runPayload = () => ({
    provider: deps.vision.name,
    model: stats?.model ?? null,
    models_tried: stats?.modelsTried ?? [],
    fallback_used: stats?.fallbackUsed ?? false,
    vision_calls: stats?.visionCalls ?? 0,
    input_tokens: stats?.usage.inputTokens ?? 0,
    output_tokens: stats?.usage.outputTokens ?? 0,
    vision_latency_ms: stats?.visionLatencyMs ?? 0,
    latency_ms: Date.now() - started,
  });
  try {
    const ocr = await loadOcrLines(deps.supabase, photo.id);
    const images = await downloadImages(deps.supabase, photo, ocr);
    const detected = await detectBooks(deps.vision, images, 'shelf');
    stats = detected.stats;
    const hits = await searchBooks(detected.detections, deps.catalogue);
    const matched = detected.detections.map((book, index) => classifyMatch(book, hits[index]!));
    const resolved = await resolveBooks(deps, photo.id, detected.detections, hits, matched, ocr);
    const items = toScanItems(detected.detections, resolved.matches);
    const result = await rpc<{ applied: boolean; items: number }>(
      deps.supabase,
      'scan_photo_complete',
      { p_photo_id: photo.id, p_run_id: runId, p_items: items, p_run: runPayload() },
      'service_role',
    );
    console.log(
      `[scan-shelf] photo ${photo.id} run ${runId}: ${result.applied ? 'done' : 'superseded'}, ` +
        `${items.length} items, ${images.length} images, ${ocr?.length ?? 0} text lines, ` +
        `${stats.visionCalls} vision calls, ` +
        `${stats.usage.inputTokens}+${stats.usage.outputTokens} tokens, ${resolved.summary}, ` +
        `${Date.now() - started} ms`,
    );
  } catch (error) {
    if (error && typeof error === 'object' && 'stats' in error) {
      stats = (error as { stats: VisionStats }).stats;
    }
    const message = publicMessage(error);
    console.error(
      `[scan-shelf] photo ${photo.id} run ${runId} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    try {
      await rpc(
        deps.supabase,
        'scan_photo_fail',
        { p_photo_id: photo.id, p_run_id: runId, p_error: message, p_run: runPayload() },
        'service_role',
      );
    } catch (failError) {
      // The photo stays `processing` and becomes claimable again after STALE_PROCESSING_SECONDS.
      console.error(
        `[scan-shelf] could not mark photo ${photo.id} as failed: ${String(failError)}`,
      );
    }
  }
}

/**
 * The model in the loop on the books the matching left ambiguous or not found. A failure (the
 * Gateway down, a timeout) keeps the matching as it was: the photo is never failed for it.
 */
async function resolveBooks(
  deps: Partial<Pick<ScanShelfDeps, 'resolve' | 'catalogue'>>,
  photoId: string,
  books: Parameters<typeof resolveMatches>[0]['books'],
  hits: Parameters<typeof resolveMatches>[0]['hits'],
  matches: MatchResult[],
  ocr: OcrLine[] | null,
): Promise<{ matches: MatchResult[]; summary: string }> {
  const config = deps.resolve;
  if (!config || !deps.catalogue) return { matches, summary: 'no model in the loop' };
  const usage: ResolveUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };
  try {
    const result = await resolveMatches({
      books,
      hits,
      matches,
      lines: ocr ?? [],
      catalogue: deps.catalogue,
      chat: gatewayChat({ ...config, usage }),
    });
    const picks = [...result.choices.values()];
    return {
      matches: result.matches,
      summary:
        `${config.model}: ${result.asked} asked, ${picks.filter((p) => p.sure).length} sure, ` +
        `${picks.filter((p) => !p.workId).length} none, ` +
        `${usage.inputTokens}+${usage.outputTokens} tokens`,
    };
  } catch (error) {
    console.warn(
      `[scan-shelf] photo ${photoId}: model in the loop skipped: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { matches, summary: 'model in the loop failed' };
  }
}

/**
 * The text Apple's recognition read on the phone (`scan_photos.ocr_lines`), or null: none sent
 * (older app, Android), or unreadable. Never fails the photo: the model reads it without them.
 */
async function loadOcrLines(supabase: SupabaseConfig, photoId: string): Promise<OcrLine[] | null> {
  try {
    const rows = await restSelect<{ ocr_lines: unknown }>(
      supabase,
      `scan_photos?id=eq.${photoId}&select=ocr_lines`,
      'service_role',
    );
    const parsed = OcrLinesSchema.safeParse(rows[0]?.ocr_lines);
    return parsed.success && parsed.data.length > 0 ? parsed.data : null;
  } catch (error) {
    console.warn(`[scan-shelf] photo ${photoId}: text lines not loaded: ${String(error)}`);
    return null;
  }
}

/**
 * The images of a photo: its tiles, or the whole photo when the app sent none (a small photo, or
 * a photo sent whole with its text lines). Each image carries the lines that fall in it.
 */
async function downloadImages(
  supabase: SupabaseConfig,
  photo: ClaimedPhoto,
  ocr: OcrLine[] | null,
): Promise<PipelineImage[]> {
  const base = photo.storage_path.replace(/\.jpg$/, '');
  const wanted =
    photo.tiles.length > 0
      ? photo.tiles.map((tile, index) => ({
          path: `${base}/tile-${index}.jpg`,
          tile,
          label: `tile-${index}`,
        }))
      : [{ path: photo.storage_path, tile: null, label: 'photo' }];
  return Promise.all(
    wanted.map(async ({ path, tile, label }) => {
      const bytes = await downloadObject(supabase, SCANS_BUCKET, path, 'service_role');
      if (!bytes) throw new HttpError(404, 'not_found', `Image not uploaded: ${label}`);
      const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
      const image: PipelineImage = {
        bytes,
        mimeType: isPng ? 'image/png' : 'image/jpeg',
        tile,
        label,
        wholePhoto: tile === null,
      };
      if (ocr) image.ocr = ocrForTile(ocr, tile);
      return image;
    }),
  );
}
