import { Pressable, StyleSheet, Text } from 'react-native';

import { hairline, radius, spacing, typography, useColors } from '@/theme';

import { Icon } from './icon';

type Props = {
  label: string;
  selected?: boolean;
  /** Shows a disclosure chevron: the chip opens a choice. */
  disclosure?: boolean;
  onPress: () => void;
  accessibilityHint?: string;
};

export function Chip({
  label,
  selected = false,
  disclosure = false,
  onPress,
  accessibilityHint,
}: Props) {
  const colors = useColors();
  const foreground = selected ? colors.onWood : colors.ink;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityHint={accessibilityHint}
      style={({ pressed }) => [
        styles.chip,
        {
          backgroundColor: selected ? colors.wood : colors.paperRaised,
          borderColor: selected ? colors.wood : colors.rule,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      <Text style={[typography.label, { color: foreground }]} numberOfLines={1}>
        {label}
      </Text>
      {disclosure ? <Icon name="chevron.down" size={11} color={foreground} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 34,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: hairline * 2,
  },
});
