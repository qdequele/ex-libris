import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

import { Button } from './button';

type Props = {
  message: string;
  hint?: string;
  tone?: 'neutral' | 'error';
  loading?: boolean;
  onRetry?: () => void;
  action?: { label: string; onPress: () => void };
  /** A second, quieter action under the first one. */
  secondaryAction?: { label: string; onPress: () => void };
};

/** Centered message for the empty, loading, no-result and error states. */
export function StateMessage({
  message,
  hint,
  tone = 'neutral',
  loading,
  onRetry,
  action,
  secondaryAction,
}: Props) {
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
        <Button label={strings.common.retry} variant="secondary" onPress={onRetry} />
      ) : null}
      {action ? <Button label={action.label} onPress={action.onPress} /> : null}
      {secondaryAction ? (
        <Button
          label={secondaryAction.label}
          variant="secondary"
          onPress={secondaryAction.onPress}
        />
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
});
