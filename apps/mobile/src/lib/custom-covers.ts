import {
  COVERS_BUCKET,
  SCANS_BUCKET,
  type Bbox,
  type ScanDecision,
  type ScanItem,
  type ScanPhoto,
} from '@exlibris/shared';
import { randomUUID } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

import { bboxToPixelRect } from './scan-crop';
import { deleteFile, readBytes } from './scan-image';
import { supabase } from './supabase';

/**
 * Covers of the books saved "hors catalogue" from a shelf scan: the spine is cut from the shelf
 * photo and uploaded to the `covers` bucket (`{household_id}/{uuid}.jpg`), and its path goes in
 * the decision (`cover_path`). Best effort: a spine that cannot be cut or uploaded is committed
 * without a cover.
 */
const SPINE_PAD = 0.04;
const SPINE_MAX_SIDE = 1200;
const SPINE_QUALITY = 0.85;
const SIGNED_URL_SECONDS = 300;

export async function attachSpineCovers(
  householdId: string,
  decisions: ScanDecision[],
  items: readonly ScanItem[],
  photos: readonly ScanPhoto[],
): Promise<ScanDecision[]> {
  const result: ScanDecision[] = [];
  for (const decision of decisions) {
    if (decision.action !== 'saved_custom' || decision.cover_path) {
      result.push(decision);
      continue;
    }
    const item = items.find((candidate) => candidate.id === decision.item_id);
    const photo = item?.photo_id ? photos.find((p) => p.id === item.photo_id) : undefined;
    if (!item?.bbox || !photo) {
      result.push(decision);
      continue;
    }
    try {
      const coverPath = await uploadSpine(householdId, photo.storage_path, item.bbox);
      result.push({ ...decision, cover_path: coverPath });
    } catch (error) {
      console.info('Spine cover skipped', error);
      result.push(decision);
    }
  }
  return result;
}

async function uploadSpine(householdId: string, photoPath: string, bbox: Bbox): Promise<string> {
  const { data, error } = await supabase.storage
    .from(SCANS_BUCKET)
    .createSignedUrl(photoPath, SIGNED_URL_SECONDS);
  if (error) throw error;

  const temporary: string[] = [];
  try {
    const downloaded = await File.downloadFileAsync(
      data.signedUrl,
      new File(Paths.cache, `shelf-${randomUUID()}.jpg`),
    );
    temporary.push(downloaded.uri);

    const source = await ImageManipulator.manipulate(downloaded.uri).renderAsync();
    const rect = bboxToPixelRect(bbox, { width: source.width, height: source.height }, SPINE_PAD);
    const context = ImageManipulator.manipulate(source).crop(rect);
    const long = Math.max(rect.width, rect.height);
    if (long > SPINE_MAX_SIDE) {
      context.resize(
        rect.width >= rect.height ? { width: SPINE_MAX_SIDE } : { height: SPINE_MAX_SIDE },
      );
    }
    const spine = await context.renderAsync();
    context.release();
    source.release();
    const saved = await spine.saveAsync({ format: SaveFormat.JPEG, compress: SPINE_QUALITY });
    spine.release();
    temporary.push(saved.uri);

    const path = `${householdId}/${randomUUID()}.jpg`;
    const { error: uploadError } = await supabase.storage
      .from(COVERS_BUCKET)
      .upload(path, await readBytes(saved.uri), { contentType: 'image/jpeg', upsert: false });
    if (uploadError) throw uploadError;
    return path;
  } finally {
    temporary.forEach(deleteFile);
  }
}
