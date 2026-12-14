import { Image } from 'expo-image';
import { StyleSheet, Text, View } from 'react-native';

import { type Palette, typography, useColors } from '@/theme';

/** The soft brand tints, picked from the name so a profile keeps its colour. */
const TINTS = ['sage', 'butter', 'sky', 'accentWash'] as const;

export function avatarTint(name: string, colors: Palette): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return colors[TINTS[hash % TINTS.length] ?? 'sage'];
}

type Props = {
  name: string;
  size?: number;
  /** The profile photo (`avatar_url`); the initial shows without one, and under it while it loads. */
  uri?: string | null;
};

/** A profile photo, or the initial on a soft tinted disc. Decorative: the name is next to it. */
export function Avatar({ name, size = 72, uri }: Props) {
  const colors = useColors();
  const initial = name.trim().charAt(0).toLocaleUpperCase('fr-FR') || '?';
  return (
    <View
      accessible={false}
      style={[
        styles.disc,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: avatarTint(name, colors),
        },
      ]}
    >
      <Text
        style={[
          typography.avatar,
          { color: colors.text, fontSize: size * 0.42, lineHeight: size * 0.55 },
        ]}
        allowFontScaling={false}
      >
        {initial}
      </Text>
      {uri ? (
        <Image
          source={{ uri }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          transition={150}
          accessible={false}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  disc: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
});
