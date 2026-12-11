import { normalizeIsbn } from '@exlibris/shared';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import * as Haptics from 'expo-haptics';
import { router, Stack, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/button';
import { IconButton } from '@/components/icon-button';
import { TextField } from '@/components/text-field';
import { bookFromLookup, encodeConfirmBook } from '@/lib/add-params';
import { lookupIsbn } from '@/lib/functions';
import { isbnInputState, sanitizeIsbnInput } from '@/lib/isbn-input';
import { fetchOwnedWorkIds } from '@/lib/library';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { radius, spacing, typography, useColors } from '@/theme';

type LookupState =
  | { kind: 'idle' }
  | { kind: 'looking'; isbn: string }
  | { kind: 'not-found'; isbn: string }
  | { kind: 'unavailable'; isbn: string }
  | { kind: 'not-a-book' };

/** ISBN: barcode scanner (EAN-13) and a manual field (the simulator has no camera). */
export default function ScanScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { household } = useHousehold();
  const [permission, requestPermission] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const [focused, setFocused] = useState(true);
  const [manual, setManual] = useState('');
  const [manualSubmitted, setManualSubmitted] = useState(false);
  const [state, setState] = useState<LookupState>({ kind: 'idle' });
  // The scanner fires many times per second: ignore codes while one is being handled.
  const busy = useRef(false);
  const lastCode = useRef<string | null>(null);

  // Release the camera when the screen is not visible (the confirmation sheet is open).
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      busy.current = false;
      return () => {
        setFocused(false);
        setTorch(false);
      };
    }, []),
  );

  async function lookup(isbn: string) {
    busy.current = true;
    setState({ kind: 'looking', isbn });
    try {
      const result = await lookupIsbn(isbn);
      const book = bookFromLookup(result);
      if (book) {
        const owned = await fetchOwnedWorkIds(household.id, [book.olWorkId]).catch(() => null);
        setState({ kind: 'idle' });
        router.push({
          pathname: '/add-confirm',
          params: {
            book: encodeConfirmBook(book),
            via: 'isbn',
            owned: owned?.has(book.olWorkId) ? '1' : '0',
          },
        });
        return;
      }
      if (result.metadata) {
        // Known outside the catalogue (e.g. Google Books): a custom book, prefilled.
        setState({ kind: 'idle' });
        router.push({
          pathname: '/add/manual',
          params: {
            isbn: result.isbn,
            title: result.metadata.title,
            authors: result.metadata.authors.join(', '),
          },
        });
        return;
      }
      setState({ kind: 'not-found', isbn });
    } catch (error) {
      console.warn('ISBN lookup failed', error);
      setState({ kind: 'unavailable', isbn });
    } finally {
      busy.current = false;
    }
  }

  function onBarcodeScanned({ data }: BarcodeScanningResult) {
    if (busy.current || data === lastCode.current) return;
    lastCode.current = data;
    const isbn = normalizeIsbn(data);
    void Haptics.selectionAsync();
    if (!isbn) {
      setState({ kind: 'not-a-book' });
      return;
    }
    void lookup(isbn);
  }

  const manualState = isbnInputState(manual);
  function submitManual() {
    setManualSubmitted(true);
    if (manualState.kind === 'valid') void lookup(manualState.isbn);
  }

  function reset() {
    lastCode.current = null;
    setState({ kind: 'idle' });
  }

  const failedIsbn = state.kind === 'not-found' || state.kind === 'unavailable' ? state.isbn : null;

  return (
    <ScrollView
      style={{ backgroundColor: colors.bg }}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl * 2 }]}
    >
      <Stack.Screen options={{ headerShown: true, title: strings.scan.title }} />

      <View style={[styles.camera, { backgroundColor: colors.text }]}>
        {permission?.granted ? (
          <>
            {focused ? (
              <CameraView
                style={StyleSheet.absoluteFill}
                facing="back"
                enableTorch={torch}
                barcodeScannerSettings={{ barcodeTypes: ['ean13'] }}
                onBarcodeScanned={state.kind === 'looking' ? undefined : onBarcodeScanned}
              />
            ) : null}
            <View style={[styles.reticle, { borderColor: colors.onAccent }]} pointerEvents="none" />
            <View style={[styles.torch, { backgroundColor: colors.surface }]}>
              <IconButton
                icon={torch ? 'flashlight.on.fill' : 'flashlight.off.fill'}
                accessibilityLabel={torch ? strings.scan.torchOff : strings.scan.torchOn}
                selected={torch}
                onPress={() => setTorch(!torch)}
              />
            </View>
          </>
        ) : (
          <View style={styles.permission}>
            <Text style={[typography.title, { color: colors.onAccent }]}>
              {strings.scan.permissionTitle}
            </Text>
            <Text style={[typography.body, styles.centered, { color: colors.onAccent }]}>
              {permission && !permission.canAskAgain
                ? strings.scan.permissionDenied
                : strings.scan.permissionBody}
            </Text>
            {permission && !permission.canAskAgain ? (
              <Button
                label={strings.scan.permissionSettings}
                onPress={() => void Linking.openSettings()}
              />
            ) : (
              <Button
                label={strings.scan.permissionAllow}
                onPress={() => void requestPermission()}
              />
            )}
          </View>
        )}
      </View>
      {permission?.granted ? (
        <Text style={[typography.meta, styles.centered, { color: colors.textMuted }]}>
          {strings.scan.aim}
        </Text>
      ) : null}

      <View style={styles.status} accessibilityLiveRegion="polite">
        {state.kind === 'looking' ? (
          <View style={styles.looking}>
            <ActivityIndicator color={colors.textFaint} />
            <Text style={[typography.body, { color: colors.textMuted }]}>
              {strings.scan.looking(state.isbn)}
            </Text>
          </View>
        ) : null}
        {state.kind === 'not-a-book' ? (
          <Text style={[typography.body, { color: colors.danger }]}>{strings.scan.notAnIsbn}</Text>
        ) : null}
        {failedIsbn ? (
          <>
            <Text style={[typography.message, { color: colors.textMuted }]}>
              {state.kind === 'not-found'
                ? strings.scan.notFound(failedIsbn)
                : strings.scan.lookupUnavailable}
            </Text>
            <Button
              label={strings.scan.enterManually}
              onPress={() => router.push({ pathname: '/add/manual', params: { isbn: failedIsbn } })}
            />
            <Button label={strings.scan.scanAgain} variant="plain" onPress={reset} />
          </>
        ) : null}
      </View>

      <View style={styles.manual}>
        <TextField
          label={strings.scan.manualLabel}
          value={manual}
          onChangeText={(text) => {
            setManual(sanitizeIsbnInput(text));
            setManualSubmitted(false);
          }}
          placeholder={strings.scan.manualPlaceholder}
          keyboardType="numbers-and-punctuation"
          autoCorrect={false}
          autoCapitalize="characters"
          returnKeyType="search"
          onSubmitEditing={submitManual}
          hint={strings.scan.manualHint}
          error={
            manualState.kind === 'invalid' || (manualSubmitted && manualState.kind === 'incomplete')
              ? strings.scan.invalidIsbn
              : null
          }
        />
        <Button
          label={strings.scan.search}
          variant="secondary"
          onPress={submitManual}
          disabled={manualState.kind !== 'valid' || state.kind === 'looking'}
        />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
  },
  camera: {
    height: 260,
    borderRadius: radius.lg,
    overflow: 'hidden',
    justifyContent: 'center',
  },
  reticle: {
    alignSelf: 'center',
    width: '72%',
    height: 110,
    borderWidth: 2,
    borderRadius: radius.md,
    opacity: 0.8,
  },
  torch: {
    position: 'absolute',
    right: spacing.md,
    bottom: spacing.md,
    borderRadius: radius.pill,
  },
  permission: {
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.xl,
  },
  centered: {
    textAlign: 'center',
  },
  status: {
    gap: spacing.sm,
  },
  looking: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  manual: {
    gap: spacing.md,
  },
});
