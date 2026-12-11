import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { strings } from '@/strings';
import { hairline, radius, spacing, typography, useColors } from '@/theme';

type Props = {
  message: string;
  hint?: string;
  tone?: 'neutral' | 'error';
  loading?: boolean;
  onRetry?: () => void;
};

/** Centered message for the empty, loading, no-result and error states. */
export function SearchMessage({ message, hint, tone = 'neutral', loading, onRetry }: Props) {
  const colors = useColors();

  return (
    <View style={styles.container} accessibilityLiveRegion="polite">
      {loading ? <ActivityIndicator color={colors.inkFaint} /> : null}
      <Text
        style={[
          typography.message,
          styles.centered,
          { color: tone === 'error' ? colors.danger : colors.inkMuted },
        ]}
      >
        {message}
      </Text>
      {hint ? (
        <Text style={[typography.body, styles.centered, { color: colors.inkFaint }]}>{hint}</Text>
      ) : null}
      {onRetry ? (
        <Pressable
          onPress={onRetry}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.button,
            { borderColor: colors.wood, opacity: pressed ? 0.6 : 1 },
          ]}
        >
          <Text style={[typography.body, styles.buttonLabel, { color: colors.wood }]}>
            {strings.search.retry}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xxl,
    paddingTop: spacing.xxl,
  },
  centered: {
    textAlign: 'center',
  },
  button: {
    marginTop: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: hairline * 2,
  },
  buttonLabel: {
    fontWeight: '600',
  },
});
