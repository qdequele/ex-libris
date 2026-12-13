import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { assessLegibility } from '@exlibris/shared';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/button';
import { IconButton } from '@/components/icon-button';
import { PhotoStateChip } from '@/components/photo-state-chip';
import {
  mergeSessionPhotos,
  useScanSession,
  useScanUrls,
  useSessionJobs,
  type SessionPhoto,
} from '@/hooks/use-scan';
import { pickPhotos } from '@/lib/pick-photos';
import { deleteFile } from '@/lib/scan-image';
import { retryScanPhoto } from '@/lib/scan-actions';
import { newScanSessionId, scanQueue } from '@/lib/scan-queue';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { hairline, radius, spacing, typography, useColors } from '@/theme';

import { recognizeText, type TextRecognition } from '../../../modules/text-recognition';

const THUMB = 64;

/** Asks whether to keep picked photos whose titles are hard to read. Resolves true to keep. */
function askKeepPicked(photos: number): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      strings.capture.pickedHardTitle,
      strings.capture.pickedHardBody(photos),
      [
        { text: strings.capture.keep, style: 'cancel', onPress: () => resolve(true) },
        {
          text: strings.capture.pickedDrop(photos),
          style: 'destructive',
          onPress: () => resolve(false),
        },
      ],
      { cancelable: false },
    );
  });
}

/** Asks whether to keep a photo whose titles are hard to read. Resolves true to keep it. */
function askKeep(verdict: 'too_small' | 'no_text'): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      verdict === 'too_small' ? strings.capture.tooSmallTitle : strings.capture.noTextTitle,
      verdict === 'too_small' ? strings.capture.tooSmallBody : strings.capture.noTextBody,
      [
        { text: strings.capture.keep, style: 'cancel', onPress: () => resolve(true) },
        { text: strings.capture.retake, style: 'default', onPress: () => resolve(false) },
      ],
      { cancelable: false },
    );
  });
}

/**
 * Shelf scan, capture: several photos in a row, each one prepared, uploaded and analysed in the
 * background while the user shoots the next one. The session is created with its first photo
 * and survives leaving this screen ("Reprendre le scan en cours").
 */
export default function ScanCaptureScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { household } = useHousehold();
  const params = useLocalSearchParams<{ sessionId?: string }>();
  const [sessionId] = useState(() => params.sessionId ?? newScanSessionId());
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [shooting, setShooting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [focused, setFocused] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // The camera only runs while this screen is in front.
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );

  const jobs = useSessionJobs(sessionId);
  const session = useScanSession(sessionId);
  const photos = mergeSessionPhotos(jobs, session.data?.photos ?? []);
  const remotePaths = photos
    .filter((photo) => !photo.localUri && photo.storagePath)
    .map((photo) => photo.storagePath as string);
  const urls = useScanUrls(remotePaths);

  async function addPhoto(uri: string, recognition?: TextRecognition | null) {
    try {
      await scanQueue.add(sessionId, household.id, uri, recognition);
      setError(null);
    } catch (cause) {
      console.warn('Could not queue a shelf photo', cause);
      setError(strings.capture.sessionError);
    }
  }

  async function shoot() {
    if (!camera.current || shooting) return;
    setShooting(true);
    try {
      const picture = await camera.current.takePictureAsync({ quality: 0.92, exif: false });
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      // Read the titles on the phone right away: a photo taken too far is retaken before
      // anything is sent. Null when recognition is unavailable (Expo Go): no check.
      setChecking(true);
      const recognition = await recognizeText(picture.uri).finally(() => setChecking(false));
      if (recognition) {
        const { verdict } = assessLegibility(
          recognition.lines,
          recognition.width,
          recognition.height,
        );
        if (verdict !== 'ok') {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          if (!(await askKeep(verdict))) {
            deleteFile(picture.uri);
            return;
          }
        }
      }
      await addPhoto(picture.uri, recognition);
    } catch (cause) {
      console.warn('Could not take a picture', cause);
      setError(strings.capture.shootError);
    } finally {
      setShooting(false);
    }
  }

  async function pick() {
    try {
      const uris = await pickPhotos(true);
      // Same check as after a shot, asked once for all the hard-to-read photos.
      setChecking(uris.length > 0);
      const read = await Promise.all(
        uris.map(async (uri) => ({ uri, recognition: await recognizeText(uri) })),
      ).finally(() => setChecking(false));
      const hard = read.filter(
        ({ recognition }) =>
          recognition !== null &&
          assessLegibility(recognition.lines, recognition.width, recognition.height).verdict !==
            'ok',
      );
      const keepHard = hard.length === 0 || (await askKeepPicked(hard.length));
      for (const photo of read) {
        if (keepHard || !hard.includes(photo)) await addPhoto(photo.uri, photo.recognition);
      }
    } catch (cause) {
      console.warn('Could not pick photos', cause);
      setError(strings.capture.pickError);
    }
  }

  function openReview() {
    router.replace({ pathname: '/scan-result', params: { sessionId } });
  }

  const granted = permission?.granted ?? false;

  return (
    <View style={[styles.screen, { backgroundColor: '#000', paddingTop: insets.top }]}>
      <View style={styles.top}>
        <IconButton
          icon="xmark"
          variant="overlay"
          accessibilityLabel={strings.capture.close}
          onPress={() => router.back()}
        />
        <Text style={[typography.label, styles.counter]} accessibilityLiveRegion="polite">
          {strings.capture.photoCount(photos.length)}
        </Text>
        <View style={styles.topSpacer} />
      </View>

      <View style={styles.viewfinder}>
        {granted && focused ? (
          <CameraView
            ref={camera}
            style={StyleSheet.absoluteFill}
            facing="back"
            onCameraReady={() => setReady(true)}
            onMountError={() => setError(strings.capture.shootError)}
          />
        ) : null}
        {!permission ? (
          <ActivityIndicator color="#fff" />
        ) : !granted ? (
          <View style={[styles.permission, { backgroundColor: colors.surface }]}>
            <Text style={[typography.title, { color: colors.text }]}>
              {strings.capture.permissionTitle}
            </Text>
            <Text style={[typography.body, { color: colors.textMuted }]}>
              {permission.canAskAgain
                ? strings.capture.permissionBody
                : strings.capture.permissionDenied}
            </Text>
            {permission.canAskAgain ? (
              <Button
                label={strings.capture.permissionAllow}
                icon="camera"
                onPress={() => void requestPermission()}
              />
            ) : (
              <Button
                label={strings.capture.permissionSettings}
                variant="secondary"
                onPress={() => void Linking.openSettings()}
              />
            )}
            <Button
              label={strings.capture.pickLabel}
              icon="photo.on.rectangle"
              variant="secondary"
              onPress={() => void pick()}
            />
          </View>
        ) : null}
        <View style={styles.adviceBox} pointerEvents="none">
          <Text style={[typography.label, styles.advice]} accessibilityLiveRegion="polite">
            {checking ? strings.capture.checking : strings.capture.advice}
          </Text>
        </View>
      </View>

      {error ? (
        <Text
          style={[typography.body, styles.error, { color: '#ffb4a8' }]}
          accessibilityRole="alert"
        >
          {error}
        </Text>
      ) : null}

      {photos.length > 0 ? (
        <ScrollView
          horizontal
          style={styles.stripScroll}
          contentContainerStyle={styles.strip}
          showsHorizontalScrollIndicator={false}
        >
          {photos.map((photo, index) => (
            <Thumb
              key={photo.photoId}
              photo={photo}
              index={index + 1}
              uri={
                photo.localUri ??
                (photo.storagePath ? (urls.data?.get(photo.storagePath) ?? null) : null)
              }
            />
          ))}
        </ScrollView>
      ) : null}

      <View style={[styles.controls, { paddingBottom: insets.bottom + spacing.md }]}>
        <Pressable
          onPress={() => void pick()}
          accessibilityRole="button"
          accessibilityLabel={strings.capture.pickLabel}
          style={styles.sideButton}
        >
          <Text style={[typography.label, styles.sideLabel]}>{strings.capture.pick}</Text>
        </Pressable>
        <Pressable
          onPress={() => void shoot()}
          disabled={!granted || !ready || shooting}
          accessibilityRole="button"
          accessibilityLabel={strings.capture.shoot}
          accessibilityState={{ disabled: !granted || !ready || shooting }}
          style={({ pressed }) => [
            styles.shutter,
            { opacity: !granted || !ready ? 0.35 : pressed || shooting ? 0.6 : 1 },
          ]}
        >
          <View style={styles.shutterInner} />
        </Pressable>
        <Pressable
          onPress={openReview}
          disabled={photos.length === 0}
          accessibilityRole="button"
          accessibilityLabel={strings.capture.review(photos.length)}
          accessibilityState={{ disabled: photos.length === 0 }}
          style={[styles.sideButton, { opacity: photos.length === 0 ? 0.35 : 1 }]}
        >
          <Text style={[typography.label, styles.sideLabel]}>{strings.capture.finish}</Text>
        </Pressable>
      </View>
    </View>
  );
}

function Thumb({ photo, index, uri }: { photo: SessionPhoto; index: number; uri: string | null }) {
  const label = strings.capture.photoLabel(index, strings.photoState[photo.display.state]);
  const retry = photo.display.retry;
  return (
    <Pressable
      onPress={retry ? () => void retryScanPhoto(photo.photoId, retry) : undefined}
      disabled={!retry}
      accessibilityRole={retry ? 'button' : 'image'}
      accessibilityLabel={label}
      accessibilityHint={retry ? strings.capture.retry : undefined}
      style={styles.thumb}
    >
      {uri ? (
        <Image source={{ uri }} style={styles.thumbImage} contentFit="cover" recyclingKey={uri} />
      ) : (
        <View style={[styles.thumbImage, { backgroundColor: '#333' }]} />
      )}
      <View style={styles.thumbChip}>
        <PhotoStateChip state={photo.display.state} compact />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  counter: {
    color: '#fff',
    flex: 1,
    textAlign: 'center',
  },
  topSpacer: {
    width: 44,
  },
  viewfinder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    backgroundColor: '#111',
  },
  permission: {
    margin: spacing.xl,
    padding: spacing.xl,
    gap: spacing.md,
    borderRadius: radius.lg,
  },
  adviceBox: {
    position: 'absolute',
    top: spacing.md,
    left: spacing.lg,
    right: spacing.lg,
    alignItems: 'center',
  },
  advice: {
    color: '#fff',
    textAlign: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.md,
    overflow: 'hidden',
  },
  error: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    textAlign: 'center',
  },
  stripScroll: {
    flexGrow: 0,
  },
  strip: {
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
  },
  thumb: {
    width: THUMB,
    height: THUMB,
  },
  thumbImage: {
    width: THUMB,
    height: THUMB,
    borderRadius: radius.md,
    borderWidth: hairline,
    borderColor: 'rgba(255,255,255,0.4)',
  },
  thumbChip: {
    position: 'absolute',
    right: -4,
    bottom: -4,
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
  },
  sideButton: {
    minWidth: 88,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sideLabel: {
    color: '#fff',
    fontSize: 15,
  },
  shutter: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 4,
    borderColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterInner: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: '#fff',
  },
});
