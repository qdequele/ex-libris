/** Profile photos live in this public bucket, as `{user_id}/{uuid}.jpg`. */
export const AVATARS_BUCKET = 'avatars';

const PUBLIC_MARKER = `/object/public/${AVATARS_BUCKET}/`;

/** The storage path of a photo of the bucket, from its public URL; null for anything else. */
export function avatarPathOf(url: string | null | undefined): string | null {
  if (!url) return null;
  const at = url.indexOf(PUBLIC_MARKER);
  if (at < 0) return null;
  const path = url.slice(at + PUBLIC_MARKER.length).split('?')[0] ?? '';
  return /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.jpg$/i.test(path) ? path : null;
}
