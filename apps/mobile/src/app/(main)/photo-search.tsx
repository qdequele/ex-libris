import { coverUrl, photoSearchPath, type ScanCandidate } from '@exlibris/shared';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { randomUUID } from 'expo-crypto';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BookCover } from '@/components/book-cover';
import { Button } from '@/components/button';
import { IconButton } from '@/components/icon-button';
import { encodeConfirmBook } from '@/lib/add-params';
import { appErrorKind } from '@/lib/errors';
import { FunctionCallError } from '@/lib/functions';
import { pickPhotos } from '@/lib/pick-photos';
import {
  ownedCopyPhrase,
  photoSearchAnswer,
  readText,
  sortAnswers,
  type PhotoSearchAnswer,
} from '@/lib/photo-search-answer';
import { searchByPhoto, uploadPhotoSearchImage } from '@/lib/scan-api';
import { deleteFile, readBytes, resizeForSearch } from '@/lib/scan-image';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { hairline, radius, spacing, typography, useColors } from '@/theme';

/** Long side of the image sent to the vision model. */
const SEARCH_MAX_SIDE = 1568;

type State =
  | { kind: 'idle' }
  | { kind: 'working'; stage: 'preparing' | 'uploading' | 'analysing' }
  | { kind: 'result'; answers: { answer: PhotoSearchAnswer; read: string | null }[] }
  | { kind: 'error'; message: string };

/** "Je l'ai ?": one photo of a cover or a spine, and whether the book is in the library. */
export default function PhotoSearchScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { household } = useHousehold();
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [focused, setFocused] = useState(true);
  const [state, setState] = useState<State>({ kind: 'idle' });

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );

  async function run(uri: string) {
    let resized: string | null = null;
    try {
      setState({ kind: 'working', stage: 'preparing' });
      resized = await resizeForSearch(uri, SEARCH_MAX_SIDE);
      setState({ kind: 'working', stage: 'uploading' });
      const path = photoSearchPath(household.id, randomUUID());
      await uploadPhotoSearchImage(path, await readBytes(resized));
      setState({ kind: 'working', stage: 'analysing' });
      const response = await searchByPhoto(path);
      const answers = response.books.map((book) => ({
        answer: photoSearchAnswer(book),
        read: readText(book),
      }));
      const order = sortAnswers(answers.map((a) => a.answer));
      answers.sort((a, b) => order.indexOf(a.answer) - order.indexOf(b.answer));
      setState({ kind: 'result', answers });
    } catch (error) {
      console.warn('Photo search failed', error);
      const unavailable =
        error instanceof FunctionCallError &&
        (error.status >= 500 || error.status === 404 || error.code === 'unreachable');
      setState({
        kind: 'error',
        message:
          appErrorKind(error) === 'network'
            ? strings.errors.network
            : unavailable
              ? strings.photoSearch.unavailable
              : strings.photoSearch.error,
      });
    } finally {
      if (resized) deleteFile(resized);
    }
  }

  async function shoot() {
    if (!camera.current) return;
    try {
      const picture = await camera.current.takePictureAsync({ quality: 0.9, exif: false });
      await run(picture.uri);
    } catch (error) {
      console.warn('Could not take a picture', error);
      setState({ kind: 'error', message: strings.capture.shootError });
    }
  }

  async function pick() {
    try {
      const [uri] = await pickPhotos(false);
      if (uri) await run(uri);
    } catch (error) {
      console.warn('Could not pick a photo', error);
      setState({ kind: 'error', message: strings.capture.pickError });
    }
  }

  function addWork(work: ScanCandidate) {
    router.push({
      pathname: '/add-confirm',
      params: {
        book: encodeConfirmBook({
          kind: 'catalogue',
          olWorkId: work.work_id,
          olEditionId: null,
          isbn: null,
          title: work.title,
          authors: work.authors,
          coverUrl: coverUrl(work.cover_id, 'M'),
        }),
        via: 'search',
      },
    });
  }

  const granted = permission?.granted ?? false;
  const showCamera = state.kind === 'idle' || state.kind === 'error';

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <View style={styles.top}>
        <IconButton icon="xmark" accessibilityLabel={strings.common.close} onPress={router.back} />
        <Text
          style={[typography.title, styles.title, { color: colors.text }]}
          accessibilityRole="header"
        >
          {strings.photoSearch.title}
        </Text>
        <View style={styles.spacer} />
      </View>

      {showCamera ? (
        <View style={styles.flex}>
          <Text style={[typography.body, styles.intro, { color: colors.textMuted }]}>
            {strings.photoSearch.intro}
          </Text>
          <View style={[styles.viewfinder, { backgroundColor: colors.inset }]}>
            {granted && focused ? (
              <CameraView
                ref={camera}
                style={StyleSheet.absoluteFill}
                facing="back"
                onCameraReady={() => setReady(true)}
              />
            ) : null}
            {permission && !granted ? (
              <View style={styles.permission}>
                <Text style={[typography.body, { color: colors.textMuted }]}>
                  {permission.canAskAgain
                    ? strings.photoSearch.permissionBody
                    : strings.capture.permissionDenied}
                </Text>
                {permission.canAskAgain ? (
                  <Button
                    label={strings.capture.permissionAllow}
                    variant="secondary"
                    onPress={() => void requestPermission()}
                  />
                ) : (
                  <Button
                    label={strings.capture.permissionSettings}
                    variant="secondary"
                    onPress={() => void Linking.openSettings()}
                  />
                )}
              </View>
            ) : null}
          </View>
          {state.kind === 'error' ? (
            <Text
              style={[typography.body, styles.intro, { color: colors.danger }]}
              accessibilityRole="alert"
            >
              {state.message}
            </Text>
          ) : null}
          <View style={[styles.actions, { paddingBottom: insets.bottom + spacing.md }]}>
            <Button
              label={strings.photoSearch.shoot}
              icon="camera"
              disabled={!granted || !ready}
              onPress={() => void shoot()}
            />
            <Button
              label={strings.photoSearch.pick}
              icon="photo.on.rectangle"
              variant="secondary"
              onPress={() => void pick()}
            />
          </View>
        </View>
      ) : state.kind === 'working' ? (
        <View style={styles.working} accessibilityLiveRegion="polite">
          <ActivityIndicator color={colors.textFaint} size="large" />
          <Text style={[typography.message, { color: colors.textMuted }]}>
            {strings.photoSearch.stage[state.stage]}
          </Text>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={[styles.results, { paddingBottom: insets.bottom + spacing.xl }]}
        >
          {state.answers.length === 0 ? (
            <Text style={[typography.message, { color: colors.textMuted }]}>
              {strings.photoSearch.unreadable}
            </Text>
          ) : state.answers.length > 1 ? (
            <Text style={[typography.kicker, { color: colors.textMuted }]}>
              {strings.photoSearch.several(state.answers.length)}
            </Text>
          ) : null}
          {state.answers.map(({ answer, read }, index) => (
            <AnswerCard key={index} answer={answer} read={read} onAdd={addWork} />
          ))}
          <Button
            label={strings.photoSearch.again}
            icon="camera"
            variant="secondary"
            onPress={() => setState({ kind: 'idle' })}
          />
        </ScrollView>
      )}
    </View>
  );
}

function AnswerCard({
  answer,
  read,
  onAdd,
}: {
  answer: PhotoSearchAnswer;
  read: string | null;
  onAdd: (work: ScanCandidate) => void;
}) {
  const colors = useColors();
  const card = [styles.card, { borderColor: colors.line, backgroundColor: colors.surface }];
  const readLine = read ? (
    <Text style={[typography.meta, { color: colors.textFaint }]}>
      {strings.photoSearch.read(read)}
    </Text>
  ) : null;

  switch (answer.kind) {
    case 'unreadable':
      return (
        <View style={card}>
          <Text style={[typography.body, { color: colors.textMuted }]}>
            {strings.photoSearch.unreadable}
          </Text>
        </View>
      );
    case 'owned':
    case 'not_owned':
      return (
        <View style={card}>
          <View style={styles.book}>
            <BookCover
              title={answer.work.title}
              authors={answer.work.authors}
              coverId={answer.work.cover_id}
              width={64}
            />
            <View style={styles.flex}>
              <Text style={[typography.title, { color: colors.text }]}>{answer.work.title}</Text>
              <Text style={[typography.body, { color: colors.textMuted }]}>
                {answer.work.authors.join(', ')}
              </Text>
              {readLine}
            </View>
          </View>
          {answer.kind === 'owned' ? (
            answer.copies.map((copy) => (
              <Text
                key={copy.id}
                style={[typography.message, { color: colors.accent }]}
                accessibilityLiveRegion="polite"
              >
                {ownedCopyPhrase(copy)}
              </Text>
            ))
          ) : (
            <>
              <Text style={[typography.message, { color: colors.text }]}>
                {strings.photoSearch.no} {strings.photoSearch.add}
              </Text>
              <Button
                label={strings.photoSearch.addAction}
                icon="plus"
                onPress={() => onAdd(answer.work)}
              />
            </>
          )}
        </View>
      );
    case 'ambiguous':
      return (
        <View style={card}>
          <Text style={[typography.body, { color: colors.text }]}>
            {strings.photoSearch.ambiguous}
          </Text>
          {readLine}
          {answer.candidates.map((candidate) => {
            const owned = answer.ownedWorkIds.has(candidate.work_id);
            return (
              <Pressable
                key={candidate.work_id}
                onPress={owned ? undefined : () => onAdd(candidate)}
                disabled={owned}
                accessibilityRole="button"
                accessibilityLabel={candidate.title}
                accessibilityHint={
                  owned ? strings.photoSearch.owned : strings.photoSearch.addAction
                }
                style={({ pressed }) => [styles.book, pressed && { opacity: 0.6 }]}
              >
                <BookCover
                  title={candidate.title}
                  authors={candidate.authors}
                  coverId={candidate.cover_id}
                  width={44}
                />
                <View style={styles.flex}>
                  <Text style={[typography.label, { color: colors.text }]}>{candidate.title}</Text>
                  <Text style={[typography.meta, { color: colors.textMuted }]}>
                    {candidate.authors.join(', ')}
                  </Text>
                  <Text
                    style={[typography.meta, { color: owned ? colors.accent : colors.textFaint }]}
                  >
                    {owned ? strings.photoSearch.owned : strings.photoSearch.addAction}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      );
    case 'not_found':
      return (
        <View style={card}>
          <Text style={[typography.body, { color: colors.text }]}>
            {strings.photoSearch.notFound(answer.title)}
          </Text>
          <Button
            label={strings.photoSearch.addCustom}
            variant="secondary"
            onPress={() => router.push('/add/manual')}
          />
        </View>
      );
  }
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  title: {
    flex: 1,
    textAlign: 'center',
  },
  spacer: {
    width: 44,
  },
  intro: {
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.md,
  },
  viewfinder: {
    flex: 1,
    marginHorizontal: spacing.xl,
    borderRadius: radius.lg,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  permission: {
    padding: spacing.xl,
    gap: spacing.md,
  },
  actions: {
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
  },
  working: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.lg,
    padding: spacing.xl,
  },
  results: {
    gap: spacing.lg,
    padding: spacing.xl,
  },
  card: {
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: radius.lg,
    borderWidth: hairline,
  },
  book: {
    flexDirection: 'row',
    gap: spacing.md,
    alignItems: 'flex-start',
  },
});
