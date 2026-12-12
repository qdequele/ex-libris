import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { spacing, typography, useColors } from '@/theme';

type Props = {
  title: string;
  hint?: string;
  children: ReactNode;
  /** Scrolls when the content may be taller than the screen. */
  scroll?: boolean;
};

/** Content of a form sheet: sized to its content (`fitToContents`), so no flex: 1. */
export function Sheet({ title, hint, children, scroll = false }: Props) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const body = (
    <>
      <View style={styles.head}>
        <Text style={[typography.heading, { color: colors.text }]} accessibilityRole="header">
          {title}
        </Text>
        {hint ? <Text style={[typography.body, { color: colors.textMuted }]}>{hint}</Text> : null}
      </View>
      {children}
    </>
  );
  const padding = { paddingBottom: Math.max(insets.bottom, spacing.lg) + spacing.md };
  return scroll ? (
    <ScrollView
      contentContainerStyle={[styles.container, padding]}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      style={styles.scroll}
    >
      {body}
    </ScrollView>
  ) : (
    <View style={[styles.container, padding]}>{body}</View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xl + spacing.sm,
  },
  head: {
    gap: spacing.xs,
  },
  scroll: {
    maxHeight: 640,
  },
});
