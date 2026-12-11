import { coverUrl } from '@exlibris/shared';
import { Image } from 'expo-image';
import { StyleSheet, Text, View } from 'react-native';

import { strings } from '@/strings';
import { hairline, radius, typography, useColors } from '@/theme';

export const COVER_WIDTH = 52;
const RATIO = 1.5; // 2:3, the usual book proportion

type Props = {
  title: string;
  /** Open Library cover id (catalogue hits). */
  coverId?: number | null;
  /** Full cover URL (copies keep a snapshot of it). */
  uri?: string | null;
  width?: number;
};

export function BookCover({ title, coverId, uri, width = COVER_WIDTH }: Props) {
  const colors = useColors();
  const source = uri ?? coverUrl(coverId ?? null, width > 120 ? 'L' : 'M');
  const frame = [
    styles.frame,
    { width, height: width * RATIO, backgroundColor: colors.paperDeep, borderColor: colors.rule },
  ];

  if (!source) {
    // No cover: a plain cloth binding stamped with the title's initial.
    return (
      <View style={[frame, styles.placeholder]} accessible={false}>
        <Text
          style={[
            typography.coverInitial,
            { color: colors.inkFaint, fontSize: Math.max(18, width * 0.35) },
          ]}
          allowFontScaling={false}
        >
          {title.trim().charAt(0).toUpperCase()}
        </Text>
      </View>
    );
  }

  return (
    <Image
      source={{ uri: source }}
      style={frame}
      contentFit="cover"
      transition={150}
      recyclingKey={source}
      accessibilityLabel={strings.book.coverLabel(title)}
    />
  );
}

const styles = StyleSheet.create({
  frame: {
    borderRadius: radius.sm,
    borderWidth: hairline,
    overflow: 'hidden',
  },
  placeholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
