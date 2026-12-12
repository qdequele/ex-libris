import { Pressable, StyleSheet, Text, View } from 'react-native';

import { hitSlop, MIN_TOUCH, typography, useColors } from '@/theme';

import { Icon, type IconName } from './icon';

type Props = {
  icon: IconName;
  /** Required: an icon button has no visible text. */
  accessibilityLabel: string;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  /** A small count on the icon (unread notifications); hidden at 0. */
  badge?: number;
  /**
   * `filled`: the icon on an accent disc, for the screen's main action (Ajouter).
   * `overlay`: a white icon on a translucent disc, for dark screens (camera, photo).
   */
  variant?: 'plain' | 'filled' | 'overlay';
};

export function IconButton({
  icon,
  accessibilityLabel,
  onPress,
  selected,
  disabled,
  badge,
  variant = 'plain',
}: Props) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={hitSlop}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, selected }}
      style={({ pressed }) => [styles.button, { opacity: disabled ? 0.4 : pressed ? 0.6 : 1 }]}
    >
      {variant === 'filled' ? (
        <View style={[styles.disc, { backgroundColor: colors.accent }]}>
          <Icon name={icon} size={18} color={colors.onAccent} />
        </View>
      ) : variant === 'overlay' ? (
        <View style={[styles.disc, styles.overlay]}>
          <Icon name={icon} size={18} color="#ffffff" />
        </View>
      ) : (
        <Icon name={icon} size={22} color={colors.text} />
      )}
      {badge ? (
        <View style={[styles.badge, { backgroundColor: colors.accent }]} accessible={false}>
          <Text style={[typography.label, styles.badgeText, { color: colors.onAccent }]}>
            {badge > 9 ? '9+' : badge}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disc: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  overlay: {
    backgroundColor: 'rgba(255,255,255,0.22)',
  },
  badge: {
    position: 'absolute',
    top: 6,
    right: 4,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 3,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    fontSize: 10,
    lineHeight: 14,
  },
});
