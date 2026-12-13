import type { ReadStatus } from '@exlibris/shared';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import type { LibraryItem } from '@/lib/library-docs';
import { strings } from '@/strings';
import { fonts, radius, spacing, typography, useColors } from '@/theme';

import { BookCover } from './book-cover';
import { accessibilitySummary } from './library-item';
import { Sticker } from './sticker';

const PILE_COVER_WIDTH = 104;

type PillProps = {
  label: string;
  hint: string;
  tone: 'accent' | 'butter' | 'sage';
  onPress: () => void;
};

/** A count on the home screen ("9 chez des amis"): a soft pill that opens the matching list. */
export function HomePill({ label, hint, tone, onPress }: PillProps) {
  const colors = useColors();
  const background = tone === 'accent' ? colors.accentWash : colors[tone];
  const color = tone === 'accent' ? colors.accentDeep : colors.text;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityHint={hint}
      hitSlop={{ top: 6, bottom: 6 }}
      style={({ pressed }) => [
        styles.pill,
        { backgroundColor: background, opacity: pressed ? 0.7 : 1 },
      ]}
    >
      <Text style={[typography.label, styles.pillText, { color }]}>{label}</Text>
    </Pressable>
  );
}

type SectionProps = {
  title: string;
  /** Right of the title: a link ("Tout voir") or a quiet note ("Salon"). */
  action?: { label: string; accessibilityLabel?: string; onPress: () => void };
  note?: string | null;
};

export function HomeSectionTitle({ title, action, note }: SectionProps) {
  const colors = useColors();
  return (
    <View style={styles.sectionTitle}>
      <Text
        style={[typography.heading, styles.flex, { color: colors.text }]}
        accessibilityRole="header"
      >
        {title}
      </Text>
      {action ? (
        <Pressable
          onPress={action.onPress}
          accessibilityRole="link"
          accessibilityLabel={action.accessibilityLabel ?? action.label}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        >
          <Text style={[typography.label, styles.link, { color: colors.accent }]}>
            {action.label}
          </Text>
        </Pressable>
      ) : note ? (
        <Text style={[typography.meta, { color: colors.textMuted }]} numberOfLines={1}>
          {note}
        </Text>
      ) : null}
    </View>
  );
}

type ShelfProps = {
  items: readonly LibraryItem[];
  readStatusOf: (item: LibraryItem) => ReadStatus | null;
  onOpen: (item: LibraryItem) => void;
};

/** "Ta pile à lire": large covers in a row that scrolls sideways. */
export function PileShelf({ items, readStatusOf, onOpen }: ShelfProps) {
  const colors = useColors();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.pile}
    >
      {items.map((item) => {
        const status = readStatusOf(item);
        return (
          <Pressable
            key={item.copy_id}
            onPress={() => onOpen(item)}
            accessibilityRole="button"
            accessibilityLabel={accessibilitySummary(item, status, null)}
            style={({ pressed }) => [styles.pileItem, { opacity: pressed ? 0.7 : 1 }]}
          >
            <View>
              <BookCover
                uri={item.cover_url}
                title={item.title}
                authors={item.authors}
                width={PILE_COVER_WIDTH}
              />
              {status === 'reading' ? (
                <Sticker label={strings.library.reading} tilt={6} style={styles.sticker} />
              ) : null}
            </View>
            <Text
              style={[typography.title, styles.pileTitle, { color: colors.text }]}
              numberOfLines={2}
            >
              {item.title}
            </Text>
            {item.authors.length > 0 ? (
              <Text style={[typography.meta, { color: colors.textMuted }]} numberOfLines={1}>
                {item.authors[0]}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

type GridProps = ShelfProps & { width: number };

/** "Rangés récemment": the latest covers on one row. */
export function RecentRow({ items, readStatusOf, onOpen, width }: GridProps) {
  const columns = 4;
  const cover = Math.floor((width - spacing.md * (columns - 1)) / columns);
  return (
    <View style={styles.recent}>
      {items.map((item) => (
        <Pressable
          key={item.copy_id}
          onPress={() => onOpen(item)}
          accessibilityRole="button"
          accessibilityLabel={accessibilitySummary(item, readStatusOf(item), null)}
          style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
        >
          <BookCover uri={item.cover_url} title={item.title} authors={item.authors} width={cover} />
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  pill: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radius.pill,
  },
  pillText: {
    fontFamily: fonts.bodyBold,
  },
  sectionTitle: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.md,
  },
  link: {
    fontFamily: fonts.bodyBold,
    fontSize: 14,
  },
  pile: {
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.xs,
  },
  pileItem: {
    width: PILE_COVER_WIDTH,
    gap: spacing.xs,
  },
  pileTitle: {
    fontSize: 14,
    lineHeight: 17,
    marginTop: spacing.xs,
  },
  sticker: {
    position: 'absolute',
    top: -8,
    right: -10,
  },
  recent: {
    flexDirection: 'row',
    gap: spacing.md,
  },
});
