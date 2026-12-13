import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { Size } from '@/lib/scan-crop';
import { addsCopy, workOf, type ReviewEntry } from '@/lib/scan-review';
import { strings } from '@/strings';
import { MIN_TOUCH, spacing, typography, useColors } from '@/theme';

import { BookCover } from './book-cover';
import { Icon } from './icon';
import { SpineCrop } from './spine-crop';

const VISUAL_HEIGHT = 72;

type Props = {
  entry: ReviewEntry;
  /** Full photo of the item (signed URL), for the spine crop. */
  photoUri: string | null;
  photoSize: Size | null;
  /** `check`: one tap checks / unchecks (found, owned); `open`: opens the detail sheet. */
  mode: 'check' | 'open';
  /** Shown when the item has no title ("Tranche illisible 2"). */
  fallbackTitle?: string;
  onPress: (entry: ReviewEntry) => void;
  onOpen: (entry: ReviewEntry) => void;
};

/** One detected book in the review: cover (or spine crop), title, author, decision. */
export const ScanItemRow = memo(function ScanItemRow({
  entry,
  photoUri,
  photoSize,
  mode,
  fallbackTitle,
  onPress,
  onOpen,
}: Props) {
  const colors = useColors();
  const { item, decision, duplicates } = entry;
  const work = workOf(item, decision);
  const custom = decision.action === 'saved_custom' ? decision : null;
  const title = work?.title ?? custom?.title ?? item.raw_title ?? fallbackTitle ?? '';
  const authorList = work?.authors ?? custom?.authors ?? (item.raw_author ? [item.raw_author] : []);
  const authors = authorList.join(', ');
  const read = item.raw_title && work && work.title !== item.raw_title ? item.raw_title : null;
  const checked = addsCopy(decision);
  const showCover = work !== null && (mode === 'check' || decision.action === 'chose_candidate');

  const status =
    mode === 'check'
      ? checked
        ? strings.review.checked
        : strings.review.unchecked
      : decision.action === 'skipped' && item.match_status === 'ambiguous'
        ? strings.review.decision.pending
        : strings.review.decision[decision.action];

  return (
    <View style={styles.row}>
      <Pressable
        onPress={() => onPress(entry)}
        accessibilityRole={mode === 'check' ? 'checkbox' : 'button'}
        accessibilityState={mode === 'check' ? { checked } : undefined}
        accessibilityLabel={[title, authors].filter(Boolean).join(', ')}
        accessibilityHint={mode === 'check' ? strings.review.toggleHint : strings.review.openHint}
        style={({ pressed }) => [styles.main, pressed && { opacity: 0.6 }]}
      >
        <View style={styles.visual}>
          {showCover ? (
            <BookCover
              title={title}
              authors={authorList}
              coverId={work?.coverId ?? null}
              width={48}
            />
          ) : item.bbox ? (
            <SpineCrop
              uri={photoUri}
              bbox={item.bbox}
              photoSize={photoSize}
              maxWidth={48}
              maxHeight={VISUAL_HEIGHT}
            />
          ) : (
            <BookCover title={title || '?'} authors={authorList} width={48} />
          )}
        </View>
        <View style={styles.text}>
          <Text style={[typography.title, { color: colors.text }]} numberOfLines={2}>
            {title}
          </Text>
          {authors ? (
            <Text style={[typography.body, { color: colors.textMuted }]} numberOfLines={1}>
              {authors}
            </Text>
          ) : null}
          {read ? (
            <Text style={[typography.meta, { color: colors.textFaint }]} numberOfLines={1}>
              {strings.review.read(read)}
            </Text>
          ) : null}
          {item.source === 'manual' ? (
            <Text style={[typography.meta, { color: colors.textFaint }]}>
              {strings.review.manual}
            </Text>
          ) : null}
          {duplicates.length > 0 ? (
            <Text style={[typography.meta, { color: colors.textFaint }]}>
              {strings.review.seenTwice(duplicates.length + 1)}
            </Text>
          ) : null}
          {mode === 'open' ? (
            <Text
              style={[typography.label, { color: checked ? colors.accent : colors.textMuted }]}
              numberOfLines={1}
            >
              {status}
            </Text>
          ) : null}
        </View>
        {mode === 'check' ? (
          <Icon
            name={checked ? 'checkmark.circle.fill' : 'circle'}
            size={26}
            color={checked ? colors.accent : colors.textFaint}
          />
        ) : null}
      </Pressable>
      <Pressable
        onPress={() => onOpen(entry)}
        accessibilityRole="button"
        accessibilityLabel={strings.review.openHint}
        style={styles.more}
        hitSlop={4}
      >
        <Icon name="chevron.right" size={14} color={colors.textFaint} />
      </Pressable>
    </View>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.xl,
    paddingRight: spacing.sm,
  },
  main: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  visual: {
    width: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    flex: 1,
    gap: 2,
  },
  more: {
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
