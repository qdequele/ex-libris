import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import type { PhotoDisplayState } from '@/lib/scan-queue-state';
import { strings } from '@/strings';
import { radius, spacing, typography, useColors } from '@/theme';

import { Icon } from './icon';

type Props = {
  state: PhotoDisplayState;
  /** Uploaded files out of the total, while sending. */
  progress?: { done: number; total: number } | null;
  /** Compact: icon only, for the thumbnails of the capture strip. */
  compact?: boolean;
};

/** préparation, envoi, analyse, terminé, erreur: where a shelf photo is in the pipeline. */
export function PhotoStateChip({ state, progress, compact = false }: Props) {
  const colors = useColors();
  const busy = state === 'preparing' || state === 'uploading' || state === 'analysing';
  const background =
    state === 'error' ? colors.danger : state === 'done' ? colors.accent : colors.surface;
  const foreground = state === 'error' || state === 'done' ? colors.onAccent : colors.text;
  const label =
    state === 'uploading' && progress && progress.total > 1
      ? `${strings.photoState.uploading} ${progress.done}/${progress.total}`
      : strings.photoState[state];

  return (
    <View
      style={[styles.chip, compact && styles.compact, { backgroundColor: background }]}
      accessibilityLabel={label}
    >
      {busy ? (
        <ActivityIndicator size="small" color={foreground} style={styles.spinner} />
      ) : (
        <Icon
          name={state === 'error' ? 'exclamationmark.triangle.fill' : 'checkmark'}
          size={11}
          color={foreground}
        />
      )}
      {compact ? null : (
        <Text style={[typography.label, styles.label, { color: foreground }]} numberOfLines={1}>
          {label}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing.xs,
    minHeight: 22,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.pill,
  },
  compact: {
    width: 22,
    paddingHorizontal: 0,
    justifyContent: 'center',
  },
  spinner: {
    transform: [{ scale: 0.6 }],
    width: 12,
    height: 12,
  },
  label: {
    fontSize: 11,
    lineHeight: 14,
  },
});
