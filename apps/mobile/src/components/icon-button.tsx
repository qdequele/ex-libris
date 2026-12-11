import { Pressable, StyleSheet } from 'react-native';

import { hitSlop, MIN_TOUCH, useColors } from '@/theme';

import { Icon, type IconName } from './icon';

type Props = {
  icon: IconName;
  /** Required: an icon button has no visible text. */
  accessibilityLabel: string;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
};

export function IconButton({ icon, accessibilityLabel, onPress, selected, disabled }: Props) {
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
      <Icon name={icon} size={22} color={colors.wood} />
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
});
