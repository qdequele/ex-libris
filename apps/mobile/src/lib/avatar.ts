import { randomUUID } from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

import { AVATARS_BUCKET, avatarPathOf } from './avatar-path';
import { deleteFile, readBytes } from './scan-image';
import { supabase } from './supabase';

/**
 * Profile photos: a square JPEG in the public bucket `avatars` (`{user_id}/{uuid}.jpg`), whose
 * public URL goes in `profiles.avatar_url`. An empty `avatar_url` means no photo.
 */
const AVATAR_SIDE = 512;
const AVATAR_QUALITY = 0.8;

export type AvatarSource = 'camera' | 'library';

/** The photo picked and cropped to a square by the system editor, or null when cancelled. */
export async function pickAvatar(source: AvatarSource): Promise<string | null> {
  const options: ImagePicker.ImagePickerOptions = {
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [1, 1],
    quality: 1,
    exif: false,
  };
  if (source === 'camera') {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) throw new Error('camera_denied');
    const shot = await ImagePicker.launchCameraAsync(options);
    return shot.canceled ? null : (shot.assets[0]?.uri ?? null);
  }
  const picked = await ImagePicker.launchImageLibraryAsync({
    ...options,
    shouldDownloadFromNetwork: true,
  });
  return picked.canceled ? null : (picked.assets[0]?.uri ?? null);
}

/** Resizes the photo, uploads it to the caller's folder and returns its public URL. */
export async function uploadAvatar(userId: string, uri: string): Promise<string> {
  const context = ImageManipulator.manipulate(uri).resize({ width: AVATAR_SIDE });
  let resized: string | null = null;
  try {
    const image = await context.renderAsync();
    try {
      resized = (await image.saveAsync({ format: SaveFormat.JPEG, compress: AVATAR_QUALITY })).uri;
    } finally {
      image.release();
    }
    const path = `${userId}/${randomUUID()}.jpg`;
    const { error } = await supabase.storage
      .from(AVATARS_BUCKET)
      .upload(path, await readBytes(resized), { contentType: 'image/jpeg', upsert: false });
    if (error) throw error;
    return supabase.storage.from(AVATARS_BUCKET).getPublicUrl(path).data.publicUrl;
  } finally {
    context.release();
    if (resized) deleteFile(resized);
  }
}

/** Best effort: a photo that is replaced or removed should not stay in the bucket. */
export async function deleteAvatarFile(url: string | null | undefined): Promise<void> {
  const path = avatarPathOf(url);
  if (!path) return;
  const { error } = await supabase.storage.from(AVATARS_BUCKET).remove([path]);
  if (error) console.info('Old profile photo kept', error.message);
}
