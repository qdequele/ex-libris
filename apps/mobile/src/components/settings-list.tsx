import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';

import { hairline, MIN_TOUCH, spacing, typography, useColors } from '@/theme';

import { Avatar } from './avatar';
import { Icon } from './icon';

/** A titled group of rows, under a hairline (Réglages, Membres et partage). */
export function SettingsSection({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  const colors = useColors();
  return (
    <View style={[styles.section, { borderTopColor: colors.rule }]}>
      <Text style={[typography.kicker, { color: colors.wood }]} accessibilityRole="header">
        {title}
      </Text>
      {hint ? <Text style={[typography.meta, { color: colors.inkMuted }]}>{hint}</Text> : null}
      {children}
    </View>
  );
}

/** A row with an optional avatar, a detail line and a disclosure chevron when tappable. */
export function SettingsRow({
  label,
  value,
  avatar,
  onPress,
  actionLabel,
}: {
  label: string;
  value?: string;
  avatar?: string;
  onPress?: () => void;
  actionLabel?: string;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={value ? `${label}, ${value}` : label}
      accessibilityHint={onPress ? actionLabel : undefined}
      style={({ pressed }) => [styles.row, { opacity: pressed ? 0.6 : 1 }]}
    >
      {avatar ? <Avatar name={avatar} size={36} /> : null}
      <View style={styles.rowText}>
        <Text style={[typography.body, { color: colors.ink }]}>{label}</Text>
        {value ? <Text style={[typography.meta, { color: colors.inkFaint }]}>{value}</Text> : null}
      </View>
      {onPress ? <Icon name="chevron.right" size={14} color={colors.inkFaint} /> : null}
    </Pressable>
  );
}

/** A setting on or off, with one explanatory line. */
export function SettingsSwitch({
  label,
  hint,
  value,
  onValueChange,
  disabled = false,
}: {
  label: string;
  hint?: string;
  value: boolean;
  onValueChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  const colors = useColors();
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={[typography.body, { color: colors.ink }]}>{label}</Text>
        {hint ? <Text style={[typography.meta, { color: colors.inkFaint }]}>{hint}</Text> : null}
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
        trackColor={{ true: colors.wood, false: colors.paperDeep }}
        accessibilityLabel={label}
        accessibilityHint={hint}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: spacing.md,
    paddingTop: spacing.lg,
    borderTopWidth: hairline,
  },
  row: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
});
