import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { spacing, typography, useColors } from '@/theme';

type Props = {
  kicker?: string;
  title: string;
  intro?: string;
  accessory?: ReactNode;
};

/** Kicker, serif title and optional intro: the head of a screen without a native header. */
export function ScreenTitle({ kicker, title, intro, accessory }: Props) {
  const colors = useColors();
  return (
    <View style={styles.container}>
      <View style={styles.row}>
        <View style={styles.text}>
          {kicker ? (
            <Text style={[typography.kicker, { color: colors.textMuted }]}>{kicker}</Text>
          ) : null}
          <Text style={[typography.display, { color: colors.text }]} accessibilityRole="header">
            {title}
          </Text>
        </View>
        {accessory}
      </View>
      {intro ? <Text style={[typography.body, { color: colors.textMuted }]}>{intro}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.md,
  },
  text: {
    flex: 1,
    gap: spacing.xs,
  },
});
