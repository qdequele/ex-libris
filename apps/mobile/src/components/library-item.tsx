import type { ReadStatus } from '@exlibris/shared';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { LibraryItem } from '@/lib/library-docs';
import { strings } from '@/strings';
import { type Palette, radius, spacing, typography, useColors } from '@/theme';

import { BookCover } from './book-cover';
import { Icon } from './icon';

/** Covers are a little smaller in a list than in search results: more rows on screen. */
const ROW_COVER_WIDTH = 44;

type Props = {
  doc: LibraryItem;
  /** Reading status of the active profile. */
  readStatus: ReadStatus | null;
  onPress: (doc: LibraryItem) => void;
  /** "Prêté à Paul" / "Prêté par Quentin". */
  loanLine?: string | null;
  /** While picking several books: whether this one is picked. Undefined outside that mode. */
  selected?: boolean;
};

export function accessibilitySummary(
  doc: LibraryItem,
  readStatus: ReadStatus | null,
  loanLine: string | null | undefined,
): string {
  const parts = [doc.title];
  if (doc.authors.length > 0) parts.push(doc.authors.join(', '));
  if (readStatus) parts.push(strings.readStatus[readStatus]);
  if (loanLine) parts.push(loanLine);
  else if (doc.status !== 'home') parts.push(strings.copyStatus[doc.status]);
  if (doc.location) parts.push(doc.location);
  return parts.join(', ');
}

/** Soft tints for reading statuses: read is sage, in progress butter, to read sky. */
export function statusTint(status: ReadStatus, colors: Palette): string {
  return status === 'read' ? colors.sage : status === 'reading' ? colors.butter : colors.sky;
}

function StatusBadge({ readStatus }: { readStatus: ReadStatus | null }) {
  const colors = useColors();
  if (!readStatus) return null;
  return (
    <View style={[styles.badge, { backgroundColor: statusTint(readStatus, colors) }]}>
      <Text style={[typography.label, { color: colors.text }]} numberOfLines={1}>
        {strings.readStatus[readStatus]}
      </Text>
    </View>
  );
}

/** The tick of a picked book, or an empty circle. */
function SelectionMark({ selected, overlay }: { selected: boolean; overlay?: boolean }) {
  const colors = useColors();
  return (
    <View
      style={[
        overlay ? styles.markOverlay : styles.mark,
        overlay && { backgroundColor: colors.bg },
      ]}
    >
      <Icon
        name={selected ? 'checkmark.circle.fill' : 'circle'}
        size={24}
        color={selected ? colors.accent : colors.textFaint}
      />
    </View>
  );
}

/**
 * A copy in list mode: the cover, the title and the author, and where the book is when it is not at
 * home. The reading status and the location are on the book's page (and read out by VoiceOver).
 */
export const LibraryRow = memo(function LibraryRow({
  doc,
  readStatus,
  onPress,
  loanLine,
  selected,
}: Props) {
  const colors = useColors();
  const authors = doc.authors.length > 0 ? doc.authors.join(', ') : strings.book.unknownAuthor;
  const selecting = selected !== undefined;
  // The one thing a row says besides the book: it is not on the shelf.
  const away = loanLine ?? (doc.status !== 'home' ? strings.copyStatus[doc.status] : null);
  return (
    <Pressable
      onPress={() => onPress(doc)}
      accessibilityRole={selecting ? 'checkbox' : 'button'}
      accessibilityState={selecting ? { checked: selected } : undefined}
      accessibilityLabel={accessibilitySummary(doc, readStatus, loanLine)}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.inset : undefined }]}
    >
      <BookCover
        uri={doc.cover_url}
        isbn={doc.isbn}
        title={doc.title}
        authors={doc.authors}
        width={ROW_COVER_WIDTH}
      />
      <View style={styles.text}>
        <Text style={[typography.title, { color: colors.text }]} numberOfLines={2}>
          {doc.title}
        </Text>
        <Text style={[typography.meta, { color: colors.textMuted }]} numberOfLines={1}>
          {authors}
        </Text>
      </View>
      {away ? (
        <View style={[styles.away, { backgroundColor: colors.accentWash }]}>
          <Text style={[typography.label, { color: colors.accentDeep }]} numberOfLines={1}>
            {away}
          </Text>
        </View>
      ) : null}
      {selecting ? <SelectionMark selected={selected} /> : null}
    </Pressable>
  );
});

/** A copy in grid mode: the cover, then the title. */
export const LibraryGridItem = memo(function LibraryGridItem({
  doc,
  readStatus,
  onPress,
  loanLine,
  width,
  selected,
}: Props & { width: number }) {
  const colors = useColors();
  const selecting = selected !== undefined;
  return (
    <Pressable
      onPress={() => onPress(doc)}
      accessibilityRole={selecting ? 'checkbox' : 'button'}
      accessibilityState={selecting ? { checked: selected } : undefined}
      accessibilityLabel={accessibilitySummary(doc, readStatus, loanLine)}
      style={({ pressed }) => [styles.cell, { width, opacity: pressed ? 0.7 : 1 }]}
    >
      <View style={selecting && !selected ? styles.dimmed : undefined}>
        <BookCover
          uri={doc.cover_url}
          isbn={doc.isbn}
          title={doc.title}
          authors={doc.authors}
          width={width}
        />
        {selecting ? <SelectionMark selected={selected} overlay /> : null}
      </View>
      <Text style={[typography.label, { color: colors.text }]} numberOfLines={2}>
        {doc.title}
      </Text>
      {loanLine ? (
        <Text style={[typography.meta, { color: colors.accent }]} numberOfLines={1}>
          {loanLine}
        </Text>
      ) : null}
      <StatusBadge readStatus={readStatus} />
    </Pressable>
  );
});

export const LIST_SEPARATOR_INSET = spacing.xl + ROW_COVER_WIDTH + spacing.lg;

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
  },
  text: {
    flex: 1,
    gap: 2,
  },
  away: {
    flexShrink: 0,
    maxWidth: '42%',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill,
  },
  badge: {
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  cell: {
    gap: spacing.xs,
  },
  mark: {
    alignSelf: 'center',
  },
  markOverlay: {
    position: 'absolute',
    top: spacing.xs,
    right: spacing.xs,
    borderRadius: radius.pill,
  },
  dimmed: {
    opacity: 0.85,
  },
});
