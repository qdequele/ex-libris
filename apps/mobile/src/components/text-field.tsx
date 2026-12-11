import { StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';

import { radius, spacing, typography, useColors } from '@/theme';

type Props = Omit<TextInputProps, 'style' | 'ref'> & {
  label: string;
  hint?: string;
  error?: string | null;
};

/** A labelled text input with an optional hint and error line. */
export function TextField({ label, hint, error, ...input }: Props) {
  const colors = useColors();
  return (
    <View style={styles.container}>
      <Text style={[typography.label, { color: colors.textMuted }]}>{label}</Text>
      <TextInput
        placeholderTextColor={colors.textFaint}
        selectionColor={colors.accent}
        accessibilityLabel={label}
        accessibilityHint={error ?? hint}
        {...input}
        style={[
          typography.body,
          styles.input,
          {
            color: colors.text,
            backgroundColor: colors.surface,
            borderColor: error ? colors.danger : colors.line,
          },
        ]}
      />
      {error ? (
        <Text style={[typography.meta, { color: colors.danger }]} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : hint ? (
        <Text style={[typography.meta, { color: colors.textFaint }]}>{hint}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: spacing.xs,
  },
  input: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
});
