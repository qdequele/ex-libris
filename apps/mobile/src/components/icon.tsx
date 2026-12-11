import { SymbolView, type SymbolViewProps } from 'expo-symbols';
import type { ColorValue } from 'react-native';

/** An SF Symbol name (the string form accepted by `SymbolView`). */
export type IconName = Extract<SymbolViewProps['name'], string>;

type Props = {
  name: IconName;
  size?: number;
  color: ColorValue;
};

/** An SF Symbol, decorative: the pressable around it carries the accessibility label. */
export function Icon({ name, size = 20, color }: Props) {
  return (
    <SymbolView
      name={name}
      size={size}
      tintColor={color}
      weight="regular"
      accessible={false}
      importantForAccessibility="no"
    />
  );
}
