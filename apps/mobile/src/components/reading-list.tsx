import type { ReadStatus } from '@exlibris/shared';
import { memo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { ListBookState, ListSort } from '@/lib/reading-list-state';
import { LIST_SORTS } from '@/lib/reading-list-state';
import type { ReadingList } from '@/lib/reading-lists';
import { strings } from '@/strings';
import { fonts, radius, spacing, typography, useColors } from '@/theme';

import { BookCover } from './book-cover';
import { Chip } from './chip';
import { Icon } from './icon';
import { IconButton } from './icon-button';
import { statusTint } from './library-item';

const CARD_WIDTH = 168;
const CARD_COVER = 44;
const CARD_COVERS = 3;

/** The name a list shows: the wishlist has a fixed one. */
export function listTitle(list: Pick<ReadingList, 'kind' | 'name'>): string {
  return list.kind === 'wishlist' ? strings.wishlist.longTitle : list.name;
}

/** A list as a card: its name, its first covers, how many books. */
export function ListCard({
  list,
  onOpen,
  width = CARD_WIDTH,
}: {
  list: ReadingList;
  onOpen: (listId: string) => void;
  width?: number;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={() => onOpen(list.id)}
      accessibilityRole="button"
      accessibilityLabel={`${listTitle(list)}, ${strings.lists.books(list.items.length)}`}
      style={({ pressed }) => [
        styles.card,
        {
          width,
          backgroundColor: colors.surface,
          borderColor: colors.line,
          opacity: pressed ? 0.7 : 1,
        },
      ]}
    >
      <View style={styles.cardCovers}>
        {list.items.length === 0 ? (
          <Icon
            name={list.kind === 'wishlist' ? 'heart' : 'text.badge.plus'}
            size={28}
            color={colors.accent}
          />
        ) : null}
        {list.items.slice(0, CARD_COVERS).map((item) => (
          <BookCover
            key={item.workKey}
            uri={item.coverUrl}
            title={item.title}
            authors={item.authors}
            width={CARD_COVER}
          />
        ))}
      </View>
      <Text style={[typography.title, styles.cardName, { color: colors.text }]} numberOfLines={2}>
        {listTitle(list)}
      </Text>
      <Text style={[typography.meta, { color: colors.textFaint }]}>
        {strings.lists.books(list.items.length)}
      </Text>
    </Pressable>
  );
}

/** The lists of the library, side by side, on the home screen. */
export function ListsShelf({
  lists,
  onOpen,
}: {
  lists: readonly ReadingList[];
  onOpen: (listId: string) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.shelf}
    >
      {lists.map((list) => (
        <ListCard key={list.id} list={list} onOpen={onOpen} />
      ))}
    </ScrollView>
  );
}

function ReadBadge({ status }: { status: ReadStatus | null }) {
  const colors = useColors();
  if (!status) return null;
  return (
    <View style={[styles.badge, { backgroundColor: statusTint(status, colors) }]}>
      <Text style={[typography.label, { color: colors.text }]}>{strings.readStatus[status]}</Text>
    </View>
  );
}

/** The order of a list's books: latest added first, or A to Z. */
export function ListSortChips({
  value,
  onChange,
}: {
  value: ListSort;
  onChange: (sort: ListSort) => void;
}) {
  return (
    <View
      style={styles.sort}
      accessibilityRole="radiogroup"
      accessibilityLabel={strings.lists.sortLabel}
    >
      {LIST_SORTS.map((sort) => (
        <Chip
          key={sort}
          label={strings.lists.sort[sort]}
          selected={value === sort}
          onPress={() => onChange(sort)}
        />
      ))}
    </View>
  );
}

type BookRowProps = {
  book: ListBookState;
  editing: boolean;
  onOpen: (book: ListBookState) => void;
  onRemove: (book: ListBookState) => void;
};

/** A book of a list: its cover, where it is and whether the active profile read it. */
export const ListBookRow = memo(function ListBookRow({
  book,
  editing,
  onOpen,
  onRemove,
}: BookRowProps) {
  const colors = useColors();
  const { item, place, readStatus } = book;
  const authors = item.authors.length > 0 ? item.authors.join(', ') : strings.book.unknownAuthor;
  const placeLabel = strings.lists.place[place];
  const label = [
    item.title,
    authors,
    placeLabel,
    readStatus ? strings.readStatus[readStatus] : null,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <View style={styles.row}>
      <Pressable
        onPress={() => onOpen(book)}
        disabled={editing || !book.copy}
        accessibilityRole={book.copy && !editing ? 'button' : undefined}
        accessibilityLabel={label}
        style={({ pressed }) => [styles.rowMain, { opacity: pressed ? 0.6 : 1 }]}
      >
        <BookCover uri={item.coverUrl} title={item.title} authors={item.authors} />
        <View style={styles.rowText}>
          <Text style={[typography.title, { color: colors.text }]} numberOfLines={2}>
            {item.title}
          </Text>
          <Text style={[typography.body, { color: colors.textMuted }]} numberOfLines={1}>
            {authors}
          </Text>
          <View style={styles.meta}>
            <ReadBadge status={readStatus} />
            <Text
              style={[
                typography.meta,
                {
                  color:
                    place === 'missing'
                      ? colors.textFaint
                      : place === 'home'
                        ? colors.textMuted
                        : colors.accent,
                },
              ]}
            >
              {placeLabel}
            </Text>
          </View>
        </View>
      </Pressable>
      {editing ? (
        <View style={styles.editActions}>
          <IconButton
            icon="minus.circle"
            accessibilityLabel={strings.lists.remove(item.title)}
            onPress={() => onRemove(book)}
          />
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  shelf: {
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
  },
  card: {
    gap: spacing.xs,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  cardCovers: {
    minHeight: 66,
    alignItems: 'center',
    flexDirection: 'row',
    gap: spacing.xs,
    marginBottom: spacing.xs,
  },
  cardName: {
    fontFamily: fonts.bodyBold,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.xl,
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  sort: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  meta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  badge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.sm,
  },
  editActions: {
    flexDirection: 'row',
    alignItems: 'center',
  },
});
