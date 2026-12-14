import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { LibraryItem } from '@/lib/library-docs';
import { strings } from '@/strings';
import { radius, spacing, typography, useColors } from '@/theme';

import { BookCover } from './book-cover';

type Props = {
  item: LibraryItem;
  /** The reader when it is not the signed-in user (a managed profile). */
  readerName: string | null;
  onOpen: (item: LibraryItem) => void;
  onFinish: (item: LibraryItem) => void;
  finishing: boolean;
};

/**
 * The one card above the library list: the book the active profile is reading, with a button to
 * mark it read. Nothing else sits between the search and the books.
 */
export function ReadingCard({ item, readerName, onOpen, onFinish, finishing }: Props) {
  const colors = useColors();
  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.line }]}>
      <Pressable
        onPress={() => onOpen(item)}
        accessibilityRole="button"
        accessibilityLabel={`${strings.library.readingKicker(readerName)} : ${item.title}`}
        style={({ pressed }) => [styles.book, { opacity: pressed ? 0.7 : 1 }]}
      >
        <BookCover uri={item.cover_url} title={item.title} authors={item.authors} width={40} />
        <View style={styles.text}>
          <Text style={[typography.kicker, styles.kicker, { color: colors.textMuted }]}>
            {strings.library.readingKicker(readerName)}
          </Text>
          <Text style={[typography.title, { color: colors.text }]} numberOfLines={1}>
            {item.title}
          </Text>
          {item.authors.length > 0 ? (
            <Text style={[typography.meta, { color: colors.textMuted }]} numberOfLines={1}>
              {item.authors.join(', ')}
            </Text>
          ) : null}
        </View>
      </Pressable>
      <Pressable
        onPress={() => onFinish(item)}
        disabled={finishing}
        accessibilityRole="button"
        accessibilityLabel={strings.library.finished}
        accessibilityHint={strings.library.finishedHint}
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        style={({ pressed }) => [
          styles.finish,
          { backgroundColor: colors.accentWash, opacity: finishing ? 0.5 : pressed ? 0.7 : 1 },
        ]}
      >
        <Text style={[typography.label, { color: colors.accentDeep }]}>
          {strings.library.finished}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  book: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  text: {
    flex: 1,
  },
  kicker: {
    fontSize: 11,
    lineHeight: 15,
  },
  finish: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
  },
});
