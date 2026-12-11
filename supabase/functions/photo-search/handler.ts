import {
  PHOTO_SEARCH_PATH_REGEX,
  PhotoSearchRequestSchema,
  SCANS_BUCKET,
  type OwnedCopy,
  type PhotoSearchBook,
  type PhotoSearchResponse,
} from '@exlibris/shared';
import { HttpError } from '../_shared/errors.ts';
import { json, readBody, type Handler } from '../_shared/http.ts';
import { detectBooks, matchBooks, type CatalogueSearch } from '../_shared/scan/pipeline.ts';
import {
  bearerToken,
  deleteObject,
  downloadObject,
  getUser,
  restSelect,
  rpc,
  type SupabaseConfig,
} from '../_shared/supabase.ts';
import { VisionError, type VisionProvider } from '../_shared/vision/types.ts';

export interface PhotoSearchDeps {
  supabase: SupabaseConfig;
  vision: VisionProvider;
  catalogue: CatalogueSearch;
}

interface CopyRow {
  id: string;
  household_id: string;
  ol_work_id: string;
  title_snapshot: string;
  location: string | null;
  status: OwnedCopy['status'];
}

/** A row of `copy_borrowers` (active loans of the caller's copies). */
interface BorrowerRow {
  copy_id: string;
  borrower_name: string | null;
  since: string;
}

function decodeBase64(value: string): Uint8Array {
  try {
    const binary = atob(value.replace(/^data:[^,]*,/, '').replace(/\s+/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    throw new HttpError(400, 'invalid_image', 'image is not valid base64');
  }
}

/**
 * POST /functions/v1/photo-search `{ path }` or `{ image, mimeType }` (PhotoSearchRequestSchema).
 * Synchronous: vision and matching on one image, then the copies of the found works in the
 * caller's households. An uploaded image is deleted afterwards, whatever the outcome.
 */
export function createPhotoSearchHandler(deps: PhotoSearchDeps): Handler {
  return async (request) => {
    const accessToken = bearerToken(request);
    await getUser(deps.supabase, accessToken);
    const body = await readBody(request, PhotoSearchRequestSchema);
    const auth = { accessToken };

    let bytes: Uint8Array;
    let mimeType: 'image/jpeg' | 'image/png';
    let uploadedPath: string | null = null;
    if ('path' in body) {
      const household = PHOTO_SEARCH_PATH_REGEX.exec(body.path)?.[1];
      const mine = await rpc<string[]>(deps.supabase, 'my_household_ids', {}, auth);
      if (!household || !mine.includes(household)) {
        throw new HttpError(404, 'not_found', 'Image not found');
      }
      // Read with the caller's token: the Storage policies check the household again.
      const downloaded = await downloadObject(deps.supabase, SCANS_BUCKET, body.path, auth);
      if (!downloaded) throw new HttpError(404, 'not_found', 'Image not found');
      bytes = downloaded;
      uploadedPath = body.path;
      mimeType = bytes[0] === 0x89 && bytes[1] === 0x50 ? 'image/png' : 'image/jpeg';
    } else {
      bytes = decodeBase64(body.image);
      mimeType = body.mimeType;
    }

    try {
      if (bytes.length < 100) throw new HttpError(400, 'invalid_image', 'Image is empty');
      const started = Date.now();
      let detected;
      try {
        detected = await detectBooks(
          deps.vision,
          [{ bytes, mimeType, tile: null, label: 'search' }],
          'search',
          1,
        );
      } catch (error) {
        if (error instanceof VisionError) throw new HttpError(502, 'upstream_error', error.message);
        throw error;
      }
      const matches = await matchBooks(detected.detections, deps.catalogue);

      const workIds = new Set<string>();
      for (const match of matches) {
        if (match.status === 'matched' && match.workId) workIds.add(match.workId);
        if (match.status === 'ambiguous') match.candidates.forEach((c) => workIds.add(c.work_id));
      }
      // The caller's own libraries only: RLS also lets a borrower read the copies lent to them.
      const householdIds =
        workIds.size === 0
          ? []
          : ((await rpc<string[] | null>(deps.supabase, 'my_household_ids', {}, auth)) ?? []);
      const copies =
        householdIds.length === 0
          ? []
          : await restSelect<CopyRow>(
              deps.supabase,
              `copies?select=id,household_id,ol_work_id,title_snapshot,location,status` +
                `&ol_work_id=in.(${[...workIds].join(',')})` +
                `&household_id=in.(${householdIds.join(',')})&order=created_at.asc`,
              auth,
            );
      const lentIds = copies.filter((copy) => copy.status === 'lent_out').map((copy) => copy.id);
      const borrowers = new Map<string, OwnedCopy['borrower']>();
      if (lentIds.length > 0) {
        const rows =
          (await rpc<BorrowerRow[] | null>(
            deps.supabase,
            'copy_borrowers',
            { p_copy_ids: lentIds },
            auth,
          )) ?? [];
        for (const row of rows) {
          // A loan to an invite not accepted yet is pending, never active: the name is set.
          borrowers.set(row.copy_id, { name: row.borrower_name ?? '', since: row.since });
        }
      }

      const books: PhotoSearchBook[] = detected.detections.map((detection, index) => {
        const match = matches[index]!;
        const works =
          match.status === 'matched' && match.workId
            ? [match.workId]
            : match.status === 'ambiguous'
              ? match.candidates.map((c) => c.work_id)
              : [];
        const owned = copies
          .filter((copy) => works.includes(copy.ol_work_id))
          .map((copy) => ({
            id: copy.id,
            householdId: copy.household_id,
            workId: copy.ol_work_id,
            title: copy.title_snapshot,
            location: copy.location,
            status: copy.status,
            borrower: borrowers.get(copy.id) ?? null,
          }));
        return {
          title: detection.title,
          author: detection.author,
          confidence: detection.confidence,
          bbox: detection.bbox,
          unreadable: !detection.title,
          matchStatus: match.status,
          match: match.status === 'matched' ? (match.candidates[0] ?? null) : null,
          candidates: match.candidates,
          owned: owned.length > 0,
          copies: owned,
        };
      });
      return json({
        books,
        model: detected.stats.model ?? deps.vision.name,
        latencyMs: Date.now() - started,
      } satisfies PhotoSearchResponse);
    } finally {
      if (uploadedPath) {
        const deleted = await deleteObject(deps.supabase, SCANS_BUCKET, uploadedPath, auth).catch(
          () => false,
        );
        if (!deleted) console.warn('[photo-search] could not delete the uploaded image');
      }
    }
  };
}
