import { Children, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { hairline, radius, spacing, typography, useColors } from '@/theme';

import { Icon } from './icon';

/** A white card of rows separated by hairlines. Rows that render nothing leave no gap. */
export function RowGroup({ children }: { children: ReactNode }) {
  const colors = useColors();
  const rows = Children.toArray(children);
  if (rows.length === 0) return null;
  return (
    <View style={[styles.group, { backgroundColor: colors.surface, borderColor: colors.line }]}>
      {rows.map((row, index) => (
        <View
          key={index}
          style={index > 0 && { borderTopWidth: hairline, borderTopColor: colors.line }}
        >
          {row}
        </View>
      ))}
    </View>
  );
}

type RowProps = {
  label: string;
  /** A short summary on the right ("Salon, étagère 2"). */
  value?: string | null;
  /** Shown in the accent colour: something to do ("Donne ton avis"). */
  invite?: boolean;
  /** A count on a tomato disc, before the chevron. */
  badge?: number;
  /** Opens another screen. Without it, the row unfolds its `children` in place. */
  onPress?: () => void;
  children?: ReactNode;
};

/**
 * One line that says what there is, and gives the detail only when asked: it opens another
 * screen (`onPress`) or unfolds its content right under it.
 */
export function DisclosureRow({ label, value, invite, badge, onPress, children }: RowProps) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const unfolds = !onPress;
  return (
    <>
      <Pressable
        onPress={onPress ?? (() => setOpen((current) => !current))}
        accessibilityRole="button"
        accessibilityLabel={value ? `${label}, ${value}` : label}
        accessibilityState={unfolds ? { expanded: open } : undefined}
        style={({ pressed }) => [styles.row, { opacity: pressed ? 0.6 : 1 }]}
      >
        <Text style={[typography.subtitle, styles.label, { color: colors.text }]}>{label}</Text>
        {value && !(unfolds && open) ? (
          <Text
            style={[
              typography.meta,
              styles.value,
              { color: invite ? colors.accent : colors.textMuted },
            ]}
            numberOfLines={1}
          >
            {value}
          </Text>
        ) : (
          <View style={styles.value} />
        )}
        {badge ? (
          <View style={[styles.badge, { backgroundColor: colors.accent }]}>
            <Text style={[typography.label, styles.badgeText, { color: colors.onAccent }]}>
              {badge > 9 ? '9+' : badge}
            </Text>
          </View>
        ) : null}
        <Icon
          name={unfolds ? (open ? 'chevron.up' : 'chevron.down') : 'chevron.right'}
          size={13}
          color={colors.textFaint}
        />
      </Pressable>
      {unfolds && open ? <View style={styles.body}>{children}</View> : null}
    </>
  );
}

const styles = StyleSheet.create({
  group: {
    borderRadius: radius.md,
    borderWidth: 1,
    overflow: 'hidden',
  },
  row: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
  },
  label: {
    flexShrink: 0,
  },
  value: {
    flex: 1,
    textAlign: 'right',
  },
  badge: {
    minWidth: 20,
    height: 20,
    paddingHorizontal: 5,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    fontSize: 11,
    lineHeight: 15,
  },
  body: {
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.lg,
  },
});
