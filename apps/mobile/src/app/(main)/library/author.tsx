import { router, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackHeader } from '@/components/back-header';
import { Button } from '@/components/button';
import { LIST_SEPARATOR_INSET, LibraryRow } from '@/components/library-item';
import { StateMessage } from '@/components/state-message';
import { useLibraryOverview } from '@/hooks/use-library';
import { booksByAuthor } from '@/lib/author-directory';
import { loanLineOf, type LibraryItem } from '@/lib/library-docs';
import { readStatusOf } from '@/lib/read-status';
import { encodeListBooks } from '@/lib/reading-list-params';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { hairline, spacing, typography, useColors } from '@/theme';

/** An author of the library (issue #10): their books on the shelves, and which ones were read. */
export default function AuthorScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { key = '', name = '' } = useLocalSearchParams<{ key?: string; name?: string }>();
  const { household, activeMember } = useHousehold();
  const overview = useLibraryOverview();
  const books = useMemo(() => booksByAuthor(overview.data?.items ?? [], key), [overview.data, key]);
  const read = books.filter((book) => readStatusOf(book, activeMember.id) === 'read').length;
  const loanLabels = { lentTo: strings.borrowed.lentTo, lentBy: strings.borrowed.lentBy };

  const openCopy = (doc: LibraryItem) =>
    router.push({ pathname: '/library/[copyId]', params: { copyId: doc.copy_id } });

  const addAllToList = () => {
    // One entry per work: two copies of a book are one book of a list.
    const works = new Map<string, LibraryItem>();
    for (const book of books) if (!works.has(book.work_key)) works.set(book.work_key, book);
    router.push({
      pathname: '/list-add',
      params: {
        books: encodeListBooks(
          [...works.values()].map((book) => ({
            workKey: book.work_key,
            title: book.title,
            authors: book.authors,
            coverUrl: book.cover_url,
          })),
        ),
      },
    });
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <BackHeader fallback="/library" />
      <FlatList
        data={books}
        keyExtractor={(doc) => doc.copy_id}
        contentInsetAdjustmentBehavior="automatic"
        renderItem={({ item }) => (
          <LibraryRow
            doc={item}
            readStatus={readStatusOf(item, activeMember.id)}
            onPress={openCopy}
            loanLine={loanLineOf(item, household.id, loanLabels)}
          />
        )}
        ItemSeparatorComponent={() => (
          <View style={[styles.separator, { backgroundColor: colors.line }]} />
        )}
        ListHeaderComponent={
          <View style={styles.header}>
            <Text style={[typography.display, { color: colors.text }]} accessibilityRole="header">
              {name}
            </Text>
            {books.length > 0 ? (
              <>
                <Text style={[typography.subtitle, { color: colors.textMuted }]}>
                  {strings.authors.booksRead(books.length, read)}
                </Text>
                <Button
                  label={strings.authors.addAllToList}
                  variant="secondary"
                  icon="text.badge.plus"
                  onPress={addAllToList}
                />
              </>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          overview.isPending ? (
            <StateMessage message={strings.common.loading} loading />
          ) : (
            <StateMessage message={strings.authors.noBooks} />
          )
        }
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl * 2 }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  header: {
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.lg,
  },
  separator: {
    height: hairline,
    marginLeft: LIST_SEPARATOR_INSET,
  },
});
