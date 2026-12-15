import type { ReadStatus } from '@exlibris/shared';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { formatDate, strings } from '@/strings';
import { radius, typography, useColors } from '@/theme';

const READ_STATUSES: ReadStatus[] = ['to_read', 'reading', 'read'];

type Props = {
  status: ReadStatus | null;
  /** `YYYY-MM-DD`, shown under a `read` status. */
  finishedAt: string | null;
  /** `null` clears the status. */
  onChange: (status: ReadStatus | null) => void;
  /** Whose reading it is, for VoiceOver ("Ta lecture", "Lecture de Léo"). */
  label: string;
};

/**
 * The active profile's status for a work: one control with three segments. Touching the selected
 * segment again clears the status.
 */
export function ReadStatusPicker({ status, finishedAt, onChange, label }: Props) {
  const colors = useColors();
  return (
    <>
      <View
        style={[styles.track, { backgroundColor: colors.inset }]}
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
      >
        {READ_STATUSES.map((value) => {
          const selected = status === value;
          return (
            <Pressable
              key={value}
              onPress={() => onChange(selected ? null : value)}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={strings.readStatus[value]}
              accessibilityHint={selected ? strings.readStatus.clearHint : undefined}
              style={({ pressed }) => [
                styles.segment,
                selected && { backgroundColor: colors.text },
                { opacity: pressed ? 0.7 : 1 },
              ]}
            >
              <Text
                style={[typography.label, { color: selected ? colors.surface : colors.textMuted }]}
                numberOfLines={1}
              >
                {strings.readStatus[value]}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {status === 'read' && finishedAt ? (
        <Text style={[typography.meta, styles.date, { color: colors.textMuted }]}>
          {strings.readStatus.readOn(formatDate(finishedAt))}
        </Text>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
    gap: 4,
    padding: 4,
    borderRadius: radius.md,
  },
  segment: {
    flex: 1,
    minHeight: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md - 4,
  },
  date: {
    textAlign: 'center',
  },
});
