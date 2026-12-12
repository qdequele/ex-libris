import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { IconButton } from '@/components/icon-button';
import { useScanReview, useScanSession, useScanUrls } from '@/hooks/use-scan';
import { DEFAULT_PHOTO_SIZE, fitContain, hitTestBoxes, type Size } from '@/lib/scan-crop';
import { addsCopy, canonicalItemId, effectiveDecision, isUnreadable } from '@/lib/scan-review';
import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

/**
 * A shelf photo with the detected boxes: a tap on a box opens its item. Opened from the review
 * strip, or from an item ("Voir sur la photo", which highlights it).
 */
export default function ScanPhotoScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { sessionId, photoId, itemId } = useLocalSearchParams<{
    sessionId: string;
    photoId: string;
    itemId?: string;
  }>();
  const session = useScanSession(sessionId, { live: false });
  const review = useScanReview(sessionId);
  const photos = session.data?.photos ?? [];
  const photo = photos.find((p) => p.id === photoId);
  const index = photos.findIndex((p) => p.id === photoId);
  const urls = useScanUrls(photo ? [photo.storage_path] : []);
  const uri = photo ? (urls.data?.get(photo.storage_path) ?? null) : null;
  const [frame, setFrame] = useState<Size | null>(null);

  const allItems = session.data?.items;
  const items = useMemo(
    () => (allItems ?? []).filter((item) => item.photo_id === photoId && item.bbox),
    [allItems, photoId],
  );
  const size: Size =
    photo?.width && photo.height
      ? { width: photo.width, height: photo.height }
      : DEFAULT_PHOTO_SIZE;
  const fit = frame ? fitContain(size, frame) : null;

  function onLayout(event: LayoutChangeEvent) {
    const { width, height } = event.nativeEvent.layout;
    setFrame({ width, height });
  }

  function onTap(event: GestureResponderEvent) {
    if (!fit || !allItems) return;
    const x = (event.nativeEvent.locationX - fit.left) / fit.width;
    const y = (event.nativeEvent.locationY - fit.top) / fit.height;
    const hit = hitTestBoxes(items, x, y);
    if (!hit) return;
    router.push({
      pathname: '/scan-item',
      params: { sessionId, itemId: canonicalItemId(allItems, hit.id) },
    });
  }

  return (
    <View style={[styles.screen, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <View style={styles.top}>
        <IconButton
          icon="xmark"
          variant="overlay"
          accessibilityLabel={strings.common.close}
          onPress={() => router.back()}
        />
        <Text style={[typography.label, styles.title]}>
          {index >= 0 ? strings.review.photoTitle(index + 1, photos.length) : ''}
        </Text>
        <View style={styles.spacer} />
      </View>
      <Pressable style={styles.frame} onLayout={onLayout} onPress={onTap} accessible={false}>
        {uri && fit ? (
          <View
            style={{
              position: 'absolute',
              left: fit.left,
              top: fit.top,
              width: fit.width,
              height: fit.height,
            }}
          >
            <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="fill" />
            {items.map((item) => {
              const bbox = item.bbox;
              if (!bbox) return null;
              const decision = effectiveDecision(item, review.decisions);
              const highlighted = item.id === itemId;
              const color = isUnreadable(item)
                ? colors.textFaint
                : addsCopy(decision)
                  ? colors.accent
                  : item.match_status === 'ambiguous'
                    ? '#e0a526'
                    : '#ffffff';
              return (
                <View
                  key={item.id}
                  pointerEvents="none"
                  style={{
                    position: 'absolute',
                    left: bbox[0] * fit.width,
                    top: bbox[1] * fit.height,
                    width: bbox[2] * fit.width,
                    height: bbox[3] * fit.height,
                    borderWidth: highlighted ? 3 : 1.5,
                    borderColor: highlighted ? '#ffffff' : color,
                    backgroundColor: highlighted ? 'rgba(255,255,255,0.18)' : 'transparent',
                  }}
                />
              );
            })}
          </View>
        ) : (
          <ActivityIndicator color="#fff" />
        )}
      </Pressable>
      <Text style={[typography.body, styles.hint]}>
        {items.length === 0 && session.data ? strings.review.noBoxes : strings.review.photoHint}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#000',
  },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  title: {
    flex: 1,
    color: '#fff',
    textAlign: 'center',
  },
  spacer: {
    width: 44,
  },
  frame: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hint: {
    color: '#ddd',
    textAlign: 'center',
    padding: spacing.lg,
  },
});
