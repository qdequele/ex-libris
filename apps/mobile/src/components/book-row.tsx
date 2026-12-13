import type { BookHit } from '@exlibris/shared';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

import { BookCover } from './book-cover';
import { Icon } from './icon';

type Props = {
  book: BookHit;
  owned?: boolean;
  onPress?: (book: BookHit) => void;
};

/** A catalogue search result: the edition that matched best, one per work. */
export const BookRow = memo(function BookRow({ book, owned = false, onPress }: Props) {
  const colors = useColors();
  const authors = book.authors.length > 0 ? book.authors.join(', ') : strings.book.unknownAuthor;
  const year = book.first_publish_year ?? strings.book.unknownYear;
  // The publisher tells which edition this is (Folio, Livre de poche…).
  const meta = [book.publisher, year, strings.book.editions(book.editions_count)]
    .filter((part) => part != null && part !== '')
    .join(' · ');

  return (
    <Pressable
      onPress={onPress ? () => onPress(book) : undefined}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.inset : undefined }]}
    >
      <BookCover
        coverId={book.cover_id}
        isbn={book.isbns[0]}
        title={book.title}
        authors={book.authors}
      />
      <View style={styles.text}>
        <Text style={[typography.title, { color: colors.text }]} numberOfLines={2}>
          {book.title}
        </Text>
        {book.subtitle ? (
          <Text style={[typography.subtitle, { color: colors.textMuted }]} numberOfLines={1}>
            {book.subtitle}
          </Text>
        ) : null}
        <Text
          style={[typography.body, styles.authors, { color: colors.textMuted }]}
          numberOfLines={1}
        >
          {authors}
        </Text>
        <Text style={[typography.meta, { color: colors.textFaint }]} numberOfLines={1}>
          {meta}
        </Text>
        {owned ? (
          <View style={styles.owned}>
            <Icon name="checkmark.seal" size={14} color={colors.accent} />
            <Text style={[typography.label, { color: colors.accent }]}>
              {strings.add.alreadyOwned}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.lg,
  },
  text: {
    flex: 1,
    gap: 2,
  },
  authors: {
    marginTop: spacing.xs,
  },
  owned: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginTop: spacing.xs,
  },
});
