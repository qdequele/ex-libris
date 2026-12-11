import type { Bbox } from '@exlibris/shared';
import { Image } from 'expo-image';
import { StyleSheet, View } from 'react-native';

import { cropLayout, DEFAULT_PHOTO_SIZE, type Size } from '@/lib/scan-crop';
import { hairline, radius, useColors } from '@/theme';

type Props = {
  /** The full shelf photo (signed URL or local file). */
  uri: string | null;
  bbox: Bbox;
  /** Pixel size of the photo (`scan_photos.width/height`); 4:3 until known. */
  photoSize: Size | null;
  maxWidth: number;
  maxHeight: number;
  accessibilityLabel?: string;
};

/**
 * The part of a shelf photo inside a detected box, drawn from the full photo (no crop file is
 * made on the server): a clipped frame holding the whole photo, shifted.
 */
export function SpineCrop({
  uri,
  bbox,
  photoSize,
  maxWidth,
  maxHeight,
  accessibilityLabel,
}: Props) {
  const colors = useColors();
  const layout = cropLayout(bbox, photoSize ?? DEFAULT_PHOTO_SIZE, {
    width: maxWidth,
    height: maxHeight,
  });
  return (
    <View
      accessible={!!accessibilityLabel}
      accessibilityRole={accessibilityLabel ? 'image' : undefined}
      accessibilityLabel={accessibilityLabel}
      style={[
        styles.frame,
        {
          width: Math.max(layout.width, 4),
          height: Math.max(layout.height, 4),
          backgroundColor: colors.paperDeep,
          borderColor: colors.rule,
        },
      ]}
    >
      {uri ? (
        <Image
          source={{ uri }}
          recyclingKey={uri}
          contentFit="fill"
          transition={120}
          style={{
            position: 'absolute',
            width: layout.imageWidth,
            height: layout.imageHeight,
            left: layout.left,
            top: layout.top,
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    overflow: 'hidden',
    borderRadius: radius.sm,
    borderWidth: hairline,
  },
});
