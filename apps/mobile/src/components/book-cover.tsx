import { coverUrl } from '@exlibris/shared';
import { Image } from 'expo-image';
import { StyleSheet, Text, View } from 'react-native';

import { strings } from '@/strings';
import { hairline, radius, typography, useColors } from '@/theme';

export const COVER_WIDTH = 52;
const COVER_HEIGHT = 78; // 2:3, the usual book proportion

type Props = {
  coverId: number | null;
  title: string;
};

export function BookCover({ coverId, title }: Props) {
  const colors = useColors();
  const uri = coverUrl(coverId, 'M');
  const frame = [styles.frame, { backgroundColor: colors.paperDeep, borderColor: colors.rule }];

  if (uri === null) {
    // No cover: a plain cloth binding stamped with the title's initial.
    return (
      <View style={[frame, styles.placeholder]} accessible={false}>
        <Text style={[typography.coverInitial, { color: colors.inkFaint }]}>
          {title.trim().charAt(0).toUpperCase()}
        </Text>
      </View>
    );
  }

  return (
    <Image
      source={{ uri }}
      style={frame}
      contentFit="cover"
      transition={150}
      recyclingKey={uri}
      accessibilityLabel={strings.book.coverLabel(title)}
    />
  );
}

const styles = StyleSheet.create({
  frame: {
    width: COVER_WIDTH,
    height: COVER_HEIGHT,
    borderRadius: radius.sm,
    borderWidth: hairline,
    overflow: 'hidden',
  },
  placeholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
