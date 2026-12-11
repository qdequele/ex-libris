import { Pressable, StyleSheet, Text, View } from 'react-native';

import { hairline, MIN_TOUCH, spacing, typography, useColors } from '@/theme';

import { Icon } from './icon';

export type Choice<T> = { value: T; label: string; description?: string };

type Props<T> = {
  choices: readonly Choice<T>[];
  selected: T;
  onSelect: (value: T) => void;
};

/** A list of mutually exclusive options with a check mark (a radio group). */
export function ChoiceList<T>({ choices, selected, onSelect }: Props<T>) {
  const colors = useColors();
  return (
    <View accessibilityRole="radiogroup">
      {choices.map((choice, index) => {
        const isSelected = choice.value === selected;
        return (
          <Pressable
            key={String(choice.value) + index}
            onPress={() => onSelect(choice.value)}
            accessibilityRole="radio"
            accessibilityState={{ checked: isSelected }}
            accessibilityLabel={
              choice.description ? `${choice.label}. ${choice.description}` : choice.label
            }
            style={({ pressed }) => [
              styles.row,
              {
                borderTopColor: colors.rule,
                borderTopWidth: index === 0 ? 0 : hairline,
                backgroundColor: pressed ? colors.paperDeep : undefined,
              },
            ]}
          >
            <View style={styles.text}>
              <Text style={[typography.body, { color: colors.ink }]}>{choice.label}</Text>
              {choice.description ? (
                <Text style={[typography.meta, { color: colors.inkFaint }]}>
                  {choice.description}
                </Text>
              ) : null}
            </View>
            {isSelected ? <Icon name="checkmark" size={18} color={colors.wood} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  text: {
    flex: 1,
    gap: 2,
  },
});
