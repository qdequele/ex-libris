import { StyleSheet, Text, View, type ViewStyle } from 'react-native';

import { radius, spacing, typography, useColors } from '@/theme';

type Props = {
  label: string;
  tone?: 'butter' | 'sage' | 'sky';
  /** Stickers lean a little; nothing else in the app does. */
  tilt?: number;
  style?: ViewStyle;
};

/**
 * A small sticker: a soft tint with a thin ink outline, slightly tilted. The only place the
 * interface uses an ink outline. For moments worth marking ("Offert", "100 livres !").
 */
export function Sticker({ label, tone = 'butter', tilt = 4, style }: Props) {
  const colors = useColors();
  return (
    <View
      style={[
        styles.sticker,
        {
          backgroundColor: colors[tone],
          borderColor: colors.text,
          transform: [{ rotate: `${tilt}deg` }],
        },
        style,
      ]}
    >
      <Text style={[typography.label, styles.text, { color: colors.text }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  sticker: {
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 3,
    borderRadius: radius.pill,
    borderWidth: 1.5,
  },
  text: {
    fontSize: 12,
    lineHeight: 16,
  },
});
