import * as ImagePicker from 'expo-image-picker';

/**
 * "Choisir dans la photothèque": the photos picked, in the order chosen (iOS limited-library
 * picker, no permission prompt needed). Empty when cancelled.
 */
export async function pickPhotos(multiple: boolean): Promise<string[]> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: multiple,
    selectionLimit: multiple ? 30 : 1,
    orderedSelection: multiple,
    // The originals: the app resizes them itself.
    quality: 1,
    exif: false,
    shouldDownloadFromNetwork: true,
  });
  if (result.canceled) return [];
  return result.assets.map((asset) => asset.uri);
}
