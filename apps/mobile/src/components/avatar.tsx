import { StyleSheet, Text, View } from 'react-native';

import { typography, useColors } from '@/theme';

/** Bindings of old books: leather and cloth tones, picked from the name so it stays stable. */
const BINDINGS = ['#7A4B2A', '#5E6B4E', '#8C2F2B', '#3F5468', '#6B4E71', '#94703A'];

export function bindingColor(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return BINDINGS[hash % BINDINGS.length] ?? BINDINGS[0]!;
}

type Props = {
  name: string;
  size?: number;
};

/** A profile initial on a binding-coloured disc. Decorative: the name is shown next to it. */
export function Avatar({ name, size = 72 }: Props) {
  const colors = useColors();
  const initial = name.trim().charAt(0).toLocaleUpperCase('fr-FR') || '?';
  return (
    <View
      accessible={false}
      style={[
        styles.disc,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: bindingColor(name) },
      ]}
    >
      <Text
        style={[
          typography.avatar,
          { color: colors.onWood, fontSize: size * 0.42, lineHeight: size * 0.55 },
        ]}
        allowFontScaling={false}
      >
        {initial}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  disc: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
