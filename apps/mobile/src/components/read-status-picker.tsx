import type { ReadStatus } from '@exlibris/shared';
import { StyleSheet, Text, View } from 'react-native';

import { formatDate, strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

import { Button } from './button';
import { Chip } from './chip';

const READ_STATUSES: ReadStatus[] = ['to_read', 'reading', 'read'];

type Props = {
  status: ReadStatus | null;
  /** `YYYY-MM-DD`, shown under a `read` status. */
  finishedAt: string | null;
  /** `null` clears the status. */
  onChange: (status: ReadStatus | null) => void;
};

/** The active profile's status for a work: three chips (tap the selected one to clear it). */
export function ReadStatusPicker({ status, finishedAt, onChange }: Props) {
  const colors = useColors();
  return (
    <>
      <View style={styles.row}>
        {READ_STATUSES.map((value) => (
          <Chip
            key={value}
            label={strings.readStatus[value]}
            selected={status === value}
            onPress={() => onChange(status === value ? null : value)}
          />
        ))}
      </View>
      {status === 'read' && finishedAt ? (
        <Text style={[typography.meta, { color: colors.textMuted }]}>
          {strings.readStatus.readOn(formatDate(finishedAt))}
        </Text>
      ) : null}
      {status ? (
        <Button
          label={strings.readStatus.clear}
          variant="plain"
          style={styles.leading}
          onPress={() => onChange(null)}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  leading: {
    alignSelf: 'flex-start',
    paddingHorizontal: 0,
  },
});
