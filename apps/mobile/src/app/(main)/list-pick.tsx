import { coverUrl, normalizeText } from '@exlibris/shared';
import { useMutation } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { memo, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BookCover } from '@/components/book-cover';
import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { StateMessage } from '@/components/state-message';
import { useBookSearch } from '@/hooks/use-book-search';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useLibraryOverview } from '@/hooks/use-library';
import { afterReadingListsChanged, useReadingList } from '@/hooks/use-reading-lists';
import { compareBooks } from '@/lib/author-directory';
import { searchErrorKind } from '@/lib/catalogue';
import { errorMessage } from '@/lib/error-message';
import type { ListBook } from '@/lib/reading-list-params';
import { addToReadingList } from '@/lib/reading-lists';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { hairline, radius, spacing, typography, useColors } from '@/theme';

type Section = { title: string; hint?: string; catalogue?: boolean; data: ListBook[] };

/**
 * Picks books to add to a list: from the library (several at once, for a series) or from the
 * catalogue, for a book the library does not have yet.
 */
export default function ListPickScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { listId } = useLocalSearchParams<{ listId: string }>();
  const { household } = useHousehold();
  const list = useReadingList(listId);
  const overview = useLibraryOverview();
  const [input, setInput] = useState('');
  const query = useDebouncedValue(input.trim(), 150);
  const catalogue = useBookSearch(input);
  const [selected, setSelected] = useState<Map<string, ListBook>>(new Map());

  const inList = useMemo(
    () => new Set((list.data?.items ?? []).map((item) => item.workKey)),
    [list.data],
  );

  const sections = useMemo((): Section[] => {
    const needle = normalizeText(query);
    // One entry per work: two copies of a book are one book of a list.
    const works = new Map<string, ListBook>();
    const sorted = [...(overview.data?.items ?? [])].sort(compareBooks);
    for (const doc of sorted) {
      if (doc.household_id !== household.id || doc.work_key === '' || works.has(doc.work_key)) {
        continue;
      }
      const haystack = normalizeText(`${doc.title} ${doc.authors.join(' ')}`);
      if (needle !== '' && !haystack.includes(needle)) continue;
      works.set(doc.work_key, {
        workKey: doc.work_key,
        title: doc.title,
        authors: doc.authors,
        coverUrl: doc.cover_url,
      });
    }
    const fromLibrary = [...works.values()];
    // A wishlist holds books the library does not have yet: only the catalogue is offered.
    const result: Section[] =
      list.data?.kind === 'wishlist'
        ? []
        : [{ title: strings.lists.fromLibrary, data: fromLibrary }];
    if (needle === '') {
      result.push({
        title: strings.lists.fromCatalogue,
        hint: strings.lists.catalogueHint,
        catalogue: true,
        data: [],
      });
    } else {
      const fromCatalogue = (catalogue.data ?? [])
        .map((hit) => ({
          workKey: `ol:${hit.id}`,
          title: hit.title,
          authors: hit.authors,
          coverUrl: coverUrl(hit.cover_id, 'M'),
        }))
        .filter((book) => !works.has(book.workKey));
      result.push({ title: strings.lists.fromCatalogue, catalogue: true, data: fromCatalogue });
    }
    return result;
  }, [overview.data, catalogue.data, query, household.id, list.data?.kind]);

  const add = useMutation({
    mutationFn: () => addToReadingList(listId, [...selected.values()]),
    onSuccess: async () => {
      await afterReadingListsChanged(household.id);
      router.back();
    },
  });

  const toggle = (book: ListBook) =>
    setSelected((current) => {
      const next = new Map(current);
      if (next.has(book.workKey)) next.delete(book.workKey);
      else next.set(book.workKey, book);
      return next;
    });

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <Stack.Screen options={{ title: strings.lists.pickBooksTitle }} />
      <View style={styles.searchBar}>
        <View style={[styles.field, { backgroundColor: colors.surface, borderColor: colors.line }]}>
          <Icon name="magnifyingglass" size={16} color={colors.textFaint} />
          <TextInput
            value={input}
            onChangeText={setInput}
            placeholder={strings.lists.searchPlaceholder}
            placeholderTextColor={colors.textFaint}
            selectionColor={colors.accent}
            accessibilityLabel={strings.lists.searchLabel}
            style={[typography.body, styles.input, { color: colors.text }]}
            autoCapitalize="none"
            autoCorrect={false}
            clearButtonMode="while-editing"
            returnKeyType="search"
          />
          {catalogue.isFetching ? (
            <ActivityIndicator size="small" color={colors.textFaint} />
          ) : null}
        </View>
      </View>
      <SectionList
        sections={sections}
        keyExtractor={(book, index) => `${book.workKey}-${index}`}
        renderItem={({ item }) => (
          <PickRow
            book={item}
            already={inList.has(item.workKey)}
            selected={selected.has(item.workKey)}
            onToggle={toggle}
          />
        )}
        renderSectionHeader={({ section }) => (
          <View style={[styles.sectionHead, { backgroundColor: colors.bg }]}>
            <Text
              style={[typography.kicker, { color: colors.textMuted }]}
              accessibilityRole="header"
            >
              {section.title}
            </Text>
            {section.catalogue && query !== '' && catalogue.isError ? (
              <Text style={[typography.meta, { color: colors.danger }]}>
                {strings.searchErrors[searchErrorKind(catalogue.error)]}
              </Text>
            ) : section.hint ? (
              <Text style={[typography.meta, { color: colors.textFaint }]}>{section.hint}</Text>
            ) : section.data.length === 0 && query !== '' && !catalogue.isFetching ? (
              <Text style={[typography.meta, { color: colors.textFaint }]}>
                {strings.lists.noMatch}
              </Text>
            ) : null}
          </View>
        )}
        stickySectionHeadersEnabled={false}
        ItemSeparatorComponent={() => (
          <View style={[styles.separator, { backgroundColor: colors.line }]} />
        )}
        ListEmptyComponent={
          overview.isPending ? <StateMessage message={strings.common.loading} loading /> : undefined
        }
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ paddingBottom: spacing.xxl * 3 }}
      />
      <View
        style={[
          styles.footer,
          {
            backgroundColor: colors.bg,
            borderTopColor: colors.line,
            paddingBottom: insets.bottom + spacing.md,
          },
        ]}
      >
        {add.isError ? (
          <Text
            style={[typography.body, { color: colors.danger }]}
            accessibilityLiveRegion="polite"
          >
            {errorMessage(add.error)}
          </Text>
        ) : null}
        <Button
          label={strings.lists.selected(selected.size)}
          disabled={selected.size === 0}
          loading={add.isPending}
          onPress={() => add.mutate()}
        />
      </View>
    </View>
  );
}

const PickRow = memo(function PickRow({
  book,
  already,
  selected,
  onToggle,
}: {
  book: ListBook;
  already: boolean;
  selected: boolean;
  onToggle: (book: ListBook) => void;
}) {
  const colors = useColors();
  const authors = book.authors.length > 0 ? book.authors.join(', ') : strings.book.unknownAuthor;
  const checked = already || selected;
  return (
    <Pressable
      onPress={() => onToggle(book)}
      disabled={already}
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled: already }}
      accessibilityLabel={`${book.title}, ${authors}${already ? `, ${strings.lists.alreadyIn}` : ''}`}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.inset : undefined }]}
    >
      <BookCover uri={book.coverUrl} title={book.title} authors={book.authors} />
      <View style={styles.rowText}>
        <Text style={[typography.title, { color: colors.text }]} numberOfLines={2}>
          {book.title}
        </Text>
        <Text style={[typography.body, { color: colors.textMuted }]} numberOfLines={1}>
          {authors}
        </Text>
        {already ? (
          <Text style={[typography.meta, { color: colors.textFaint }]}>
            {strings.lists.alreadyIn}
          </Text>
        ) : null}
      </View>
      <Icon
        name={checked ? 'checkmark.circle.fill' : 'circle'}
        size={22}
        color={already ? colors.textFaint : checked ? colors.accent : colors.textFaint}
      />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  searchBar: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  input: {
    flex: 1,
    paddingVertical: spacing.md,
  },
  sectionHead: {
    gap: 2,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  separator: {
    height: hairline,
    marginLeft: spacing.xl,
  },
  footer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    borderTopWidth: hairline,
  },
});
