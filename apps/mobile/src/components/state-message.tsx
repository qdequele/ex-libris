import { StyleSheet, Text, View } from 'react-native';

import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

import { Bouquin, BouquinLoader } from './bouquin';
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
  /**
   * Shows Bouquin above the message, for empty screens worth a smile, not errors. `nap`: Bouquin
   * sleeps, for a search or a list with nothing in it.
   */
  mascot?: boolean | 'nap';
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
  mascot = false,
}: Props) {
  const colors = useColors();

  return (
    <View style={styles.container} accessibilityLiveRegion="polite">
      {loading ? <BouquinLoader /> : null}
      {mascot && !loading && tone !== 'error' ? (
        <Bouquin size={150} move={mascot === 'nap' ? 'nap' : undefined} />
      ) : null}
      <Text
        style={[
          typography.message,
          styles.centered,
          { color: tone === 'error' ? colors.danger : colors.textMuted },
        ]}
      >
        {message}
      </Text>
      {hint ? (
        <Text style={[typography.body, styles.centered, { color: colors.textFaint }]}>{hint}</Text>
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
