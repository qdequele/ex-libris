import { CommitScanSessionResultSchema } from '@exlibris/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Bouquin } from '@/components/bouquin';
import { Button } from '@/components/button';
import { StateMessage } from '@/components/state-message';
import { scanSummary } from '@/lib/scan-summary';
import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

function parseResult(value: string | undefined) {
  try {
    const parsed = CommitScanSessionResultSchema.safeParse(JSON.parse(value ?? ''));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** After the commit: "143 livres ajoutés, 6 enregistrés hors catalogue", then the library. */
export default function ScanSummaryScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ result: string; location?: string }>();
  const result = parseResult(params.result);

  function viewLibrary() {
    router.dismissAll();
    router.navigate('/library');
  }

  if (!result) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
        <StateMessage
          message={strings.errors.unknown}
          action={{ label: strings.scanSummary.viewLibrary, onPress: viewLibrary }}
        />
      </View>
    );
  }

  const summary = scanSummary(result, params.location || null);

  return (
    <View
      style={[
        styles.screen,
        {
          backgroundColor: colors.bg,
          paddingTop: insets.top + spacing.xxl,
          paddingBottom: insets.bottom + spacing.xl,
        },
      ]}
    >
      <View style={styles.body}>
        <View style={styles.mascot}>
          <Bouquin mood="happy" size={200} />
        </View>
        <Text style={[typography.kicker, { color: colors.textMuted }]}>
          {strings.scanSummary.kicker}
        </Text>
        <Text
          style={[typography.display, { color: colors.text }]}
          accessibilityRole="header"
          accessibilityLiveRegion="polite"
        >
          {summary.headline}
        </Text>
        {summary.details.map((line) => (
          <Text key={line} style={[typography.body, { color: colors.textMuted }]}>
            {line}
          </Text>
        ))}
      </View>
      <View style={styles.actions}>
        <Button label={strings.scanSummary.viewLibrary} onPress={viewLibrary} />
        <Button
          label={strings.scanSummary.scanAnother}
          variant="secondary"
          icon="camera"
          onPress={() => router.replace('/scan-capture')}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  mascot: {
    alignItems: 'center',
    marginBottom: spacing.md,
  },
  screen: {
    flex: 1,
    paddingHorizontal: spacing.xl,
    justifyContent: 'space-between',
  },
  body: {
    gap: spacing.md,
  },
  actions: {
    gap: spacing.sm,
  },
});
