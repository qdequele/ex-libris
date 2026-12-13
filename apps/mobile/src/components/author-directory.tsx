import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { LibraryItem } from '@/lib/library-docs';
import { strings } from '@/strings';
import { fonts, hairline, MIN_TOUCH, spacing, typography, useColors } from '@/theme';

import { BookCover } from './book-cover';
import { Icon } from './icon';

const MINI_COVER = 28;
const MAX_COVERS = 3;

type AuthorRowProps = {
  authorKey: string;
  name: string;
  books: readonly LibraryItem[];
  onPress: (key: string, name: string) => void;
};

/** An author of the directory: name, number of books, the first covers. */
export const AuthorRow = memo(function AuthorRow({
  authorKey,
  name,
  books,
  onPress,
}: AuthorRowProps) {
  const colors = useColors();
  return (
    <Pressable
      onPress={() => onPress(authorKey, name)}
      accessibilityRole="button"
      accessibilityLabel={strings.authors.openAuthor(name, books.length)}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.inset : undefined }]}
    >
      <View style={styles.text}>
        <Text style={[typography.body, styles.name, { color: colors.text }]} numberOfLines={1}>
          {name}
        </Text>
        <Text style={[typography.meta, { color: colors.textFaint }]}>
          {strings.authors.books(books.length)}
        </Text>
      </View>
      <View style={styles.covers}>
        {books.slice(0, MAX_COVERS).map((book) => (
          <BookCover
            key={book.copy_id}
            uri={book.cover_url}
            title={book.title}
            authors={book.authors}
            width={MINI_COVER}
          />
        ))}
      </View>
      <Icon name="chevron.right" size={14} color={colors.textFaint} />
    </Pressable>
  );
});

/** The letter heading a section of the directory. */
export function LetterHeader({ letter }: { letter: string }) {
  const colors = useColors();
  return (
    <View style={[styles.letter, { backgroundColor: colors.bg, borderBottomColor: colors.line }]}>
      <Text style={[typography.heading, { color: colors.accent }]} accessibilityRole="header">
        {letter}
      </Text>
    </View>
  );
}

/** The A–Z strip on the right edge: a tap jumps to the letter. */
export function AlphabetIndex({
  letters,
  onJump,
}: {
  letters: readonly string[];
  onJump: (index: number) => void;
}) {
  const colors = useColors();
  if (letters.length < 2) return null;
  return (
    <View style={styles.index} pointerEvents="box-none">
      {letters.map((letter, index) => (
        <Pressable
          key={letter}
          onPress={() => onJump(index)}
          accessibilityRole="button"
          accessibilityLabel={strings.authors.jumpTo(letter)}
          hitSlop={{ left: 12, right: 8 }}
          style={({ pressed }) => [styles.indexLetter, { opacity: pressed ? 0.5 : 1 }]}
        >
          <Text style={[typography.label, styles.indexText, { color: colors.accent }]}>
            {letter}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

export const AUTHOR_ROW_HEIGHT = 64;

const styles = StyleSheet.create({
  row: {
    minHeight: AUTHOR_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingLeft: spacing.xl,
    paddingRight: spacing.xl + spacing.lg,
    paddingVertical: spacing.sm,
  },
  text: {
    flex: 1,
    gap: 2,
  },
  name: {
    fontFamily: fonts.bodyBold,
  },
  covers: {
    flexDirection: 'row',
    gap: spacing.xs,
  },
  letter: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.xs,
    borderBottomWidth: hairline,
  },
  index: {
    position: 'absolute',
    right: 2,
    top: 0,
    bottom: 0,
    justifyContent: 'center',
  },
  indexLetter: {
    minHeight: Math.min(MIN_TOUCH, 18),
    paddingHorizontal: spacing.xs,
    alignItems: 'center',
    justifyContent: 'center',
  },
  indexText: {
    fontSize: 11,
    lineHeight: 15,
  },
});
