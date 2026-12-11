import { ActivityIndicator, Pressable, StyleSheet, Text, type ViewStyle } from 'react-native';

import { MIN_TOUCH, radius, spacing, typography, useColors } from '@/theme';

import { Icon, type IconName } from './icon';

type Props = {
  label: string;
  onPress: () => void;
  /** primary: tomato fill; secondary: white with a soft border; plain: text only; danger: red text. */
  variant?: 'primary' | 'secondary' | 'plain' | 'danger';
  icon?: IconName;
  loading?: boolean;
  disabled?: boolean;
  accessibilityHint?: string;
  style?: ViewStyle;
};

export function Button({
  label,
  onPress,
  variant = 'primary',
  icon,
  loading = false,
  disabled = false,
  accessibilityHint,
  style,
}: Props) {
  const colors = useColors();
  const inactive = disabled || loading;
  const foreground =
    variant === 'primary' ? colors.onAccent : variant === 'danger' ? colors.danger : colors.accent;

  return (
    <Pressable
      onPress={onPress}
      disabled={inactive}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: inactive, busy: loading }}
      style={({ pressed }) => [
        styles.base,
        variant === 'primary' && [styles.primary, { backgroundColor: colors.accent }],
        variant === 'secondary' && {
          backgroundColor: colors.surface,
          borderColor: colors.line,
          borderWidth: 1,
        },
        (variant === 'plain' || variant === 'danger') && styles.plain,
        { opacity: inactive ? 0.5 : pressed ? 0.7 : 1 },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={foreground} />
      ) : icon ? (
        <Icon name={icon} size={18} color={foreground} />
      ) : null}
      <Text style={[typography.button, styles.label, { color: foreground }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
  },
  primary: {
    minHeight: 52,
  },
  plain: {
    paddingHorizontal: spacing.md,
  },
  label: {
    textAlign: 'center',
    flexShrink: 1,
  },
});
