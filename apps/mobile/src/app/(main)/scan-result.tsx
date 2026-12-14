import { router, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Bouquin } from '@/components/bouquin';
import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { IconButton } from '@/components/icon-button';
import { StateMessage } from '@/components/state-message';
import { useCommitScan } from '@/hooks/use-commit-scan';
import {
  mergeSessionPhotos,
  useScanReview,
  useScanSession,
  useSessionJobs,
} from '@/hooks/use-scan';
import { errorMessage } from '@/lib/error-message';
import { scanBoard, type BoardSpine } from '@/lib/scan-result';
import { groupReviewItems, reviewCounts } from '@/lib/scan-review';
import { strings } from '@/strings';
import { fonts, radius, shadows, spacing, typography, useColors, type Palette } from '@/theme';

const SHELF_HEIGHT = 92;
const SPINE_STEP = 18;

/**
 * Shelf scan, result (direction E, "Signature"): once the photos are read, how many books Bouquin
 * found, which ones it doubts, and one tap to shelve the sure ones. The review stays one tap away.
 */
export default function ScanResultScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const session = useScanSession(sessionId);
  const jobs = useSessionJobs(sessionId);
  const review = useScanReview(sessionId);
  const bundle = session.data;
  const items = useMemo(() => bundle?.items ?? [], [bundle]);
  const photos = mergeSessionPhotos(jobs, bundle?.photos ?? []);
  const location = review.location ?? bundle?.session?.location ?? '';

  const sections = useMemo(
    () => groupReviewItems(items, review.decisions),
    [items, review.decisions],
  );
  const counts = reviewCounts(sections, review.decisions);
  const maxSpines = Math.floor((width - spacing.xl * 2 - 28) / SPINE_STEP);
  const board = scanBoard(sections, maxSpines);

  const done = photos.filter((photo) => photo.display.state === 'done').length;
  const failed = photos.filter((photo) => photo.display.state === 'error').length;
  const pending = photos.length - done - failed;

  const commit = useCommitScan(sessionId, () => {
    router.dismissAll();
    router.navigate('/library');
  });

  const openReview = () => router.replace({ pathname: '/scan-review', params: { sessionId } });
  const status = bundle?.session?.status;
  const screen = [styles.screen, { backgroundColor: colors.bg, paddingTop: insets.top }];

  if (session.isPending) {
    return (
      <View style={screen}>
        <StateMessage message={strings.common.loading} loading />
      </View>
    );
  }
  if (session.isError && !bundle) {
    return (
      <View style={screen}>
        <StateMessage
          tone="error"
          message={strings.review.loadError}
          hint={errorMessage(session.error)}
          onRetry={() => void session.refetch()}
        />
      </View>
    );
  }
  if (status === 'completed' || status === 'cancelled' || !bundle?.session) {
    return (
      <View style={screen}>
        <StateMessage
          message={
            status === 'completed' ? strings.review.completed : strings.review.notFoundSession
          }
          action={{ label: strings.scanSummary.viewLibrary, onPress: () => router.back() }}
        />
      </View>
    );
  }

  const top = (
    <View style={styles.top}>
      <IconButton
        icon="xmark"
        accessibilityLabel={strings.scanResult.close}
        onPress={router.back}
      />
      <Text style={[typography.label, styles.where, { color: colors.textMuted }]} numberOfLines={1}>
        {strings.scanResult.header(location.trim() || null, photos.length)}
      </Text>
    </View>
  );

  // Still reading: Bouquin works, the books found so far are already in the review.
  if (pending > 0) {
    return (
      <View style={screen}>
        {top}
        <View style={styles.waiting}>
          <Mascot colors={colors} mood="calm" reading />
          <Text
            style={[typography.message, styles.center, { color: colors.text }]}
            accessibilityLiveRegion="polite"
          >
            {strings.scanResult.analysing}
          </Text>
          <Text style={[typography.body, styles.center, { color: colors.textMuted }]}>
            {strings.review.progress(done, photos.length)}
          </Text>
          {items.length > 0 ? (
            <Button label={strings.scanResult.seeSoFar} variant="plain" onPress={openReview} />
          ) : null}
        </View>
      </View>
    );
  }

  const toAdd = counts.toAdd;
  return (
    <View style={screen}>
      {top}
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xl }]}
      >
        <Mascot colors={colors} mood="happy" confetti={board.found > 0} />
        <Text
          style={[typography.display, styles.headline, { color: colors.text }]}
          accessibilityRole="header"
        >
          {strings.scanResult.headline(board.found)}
        </Text>
        <Text style={[typography.body, styles.lead, { color: colors.textMuted }]}>
          {board.found > 0
            ? strings.scanResult.body(photos.length, board.toCheck, board.owned)
            : strings.scanResult.nothingYet}
        </Text>
        {failed > 0 ? (
          <Text style={[typography.meta, { color: colors.danger }]}>
            {strings.review.photoErrors(failed)}
          </Text>
        ) : null}

        {board.found > 0 ? (
          <>
            <Shelf spines={board.spines} hidden={board.hiddenSpines} colors={colors}>
              {strings.scanResult.shelfLabel(board.found, board.toCheck)}
            </Shelf>
            <View style={[styles.card, shadows.card, { backgroundColor: colors.surface }]}>
              <CountRow label={strings.scanResult.ready} value={board.ready} colors={colors} />
              <CountRow
                label={strings.scanResult.toCheck}
                value={board.toCheck}
                colors={colors}
                highlight={board.toCheck > 0}
              />
              <CountRow label={strings.scanResult.owned} value={board.owned} colors={colors} last />
            </View>
          </>
        ) : null}

        <View style={styles.actions}>
          {commit.isError ? (
            <Text style={[typography.meta, { color: colors.danger }]} accessibilityRole="alert">
              {errorMessage(commit.error)}
            </Text>
          ) : null}
          {toAdd > 0 ? (
            <Button
              label={
                commit.isPending ? strings.scanResult.shelving : strings.scanResult.shelve(toAdd)
              }
              loading={commit.isPending}
              accessibilityHint={
                board.toCheck > 0 ? strings.scanResult.leftOut(board.toCheck) : undefined
              }
              onPress={() =>
                commit.mutate({
                  items,
                  decisions: review.decisions,
                  photos: bundle.photos,
                  location,
                })
              }
            />
          ) : null}
          <Button
            label={
              board.toCheck > 0
                ? strings.scanResult.checkFirst(board.toCheck)
                : strings.scanResult.reviewList
            }
            variant={toAdd > 0 ? 'plain' : 'primary'}
            disabled={commit.isPending}
            onPress={openReview}
          />
          {toAdd > 0 && board.toCheck > 0 ? (
            <Text style={[typography.meta, styles.center, { color: colors.textFaint }]}>
              {strings.scanResult.leftOut(board.toCheck)}
            </Text>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

const CONFETTI = [
  { top: 14, left: 18, rotate: '-24deg', tone: 'accent' },
  { top: 6, left: 104, rotate: '18deg', tone: 'sage' },
  { top: 40, left: 150, rotate: '40deg', tone: 'sky' },
  { top: 120, left: 8, rotate: '12deg', tone: 'sky' },
  { top: 134, left: 140, rotate: '-30deg', tone: 'accent' },
  { top: 64, left: -4, rotate: '64deg', tone: 'sage' },
] as const;

/** Bouquin on a butter disc; confetti when there is something to celebrate. */
function Mascot({
  colors,
  mood,
  confetti = false,
  reading = false,
}: {
  colors: Palette;
  mood: 'happy' | 'calm';
  confetti?: boolean;
  /** While the photos are read: Bouquin's eyes follow the spines. */
  reading?: boolean;
}) {
  return (
    <View style={styles.mascot} accessible={false}>
      <View style={[styles.disc, { backgroundColor: colors.butter }]}>
        <Bouquin mood={mood} size={118} move={reading ? 'read' : undefined} />
      </View>
      {confetti
        ? CONFETTI.map((piece) => (
            <View
              key={`${piece.top}-${piece.left}`}
              style={[
                styles.confetti,
                {
                  top: piece.top,
                  left: piece.left,
                  backgroundColor: colors[piece.tone],
                  transform: [{ rotate: piece.rotate }],
                },
              ]}
            />
          ))
        : null}
    </View>
  );
}

function spineColor(spine: BoardSpine, colors: Palette): string {
  const tones = [
    colors.accent,
    colors.sage,
    colors.butter,
    colors.sky,
    colors.accentDeep,
    colors.bouquinCheek,
    colors.textMuted,
    colors.bouquin,
  ];
  return tones[spine.tone % tones.length] ?? colors.accent;
}

/** The books seen, drawn as spines on a shelf; a "?" on the ones Bouquin doubts. */
function Shelf({
  spines,
  hidden,
  colors,
  children,
}: {
  spines: BoardSpine[];
  hidden: number;
  colors: Palette;
  children: string;
}) {
  return (
    <View accessible accessibilityLabel={children}>
      <View style={styles.spines}>
        {spines.map((spine) => (
          <View
            key={spine.id}
            style={[
              styles.spine,
              {
                width: spine.width,
                height: Math.round(SHELF_HEIGHT * spine.height),
                backgroundColor: spineColor(spine, colors),
              },
            ]}
          >
            {spine.doubtful ? (
              <View
                style={[styles.doubt, { backgroundColor: colors.butter, borderColor: colors.text }]}
              >
                <Text style={[styles.doubtText, { color: colors.text }]} allowFontScaling={false}>
                  ?
                </Text>
              </View>
            ) : null}
          </View>
        ))}
        {hidden > 0 ? (
          <Text style={[typography.label, styles.more, { color: colors.textMuted }]}>
            +{hidden}
          </Text>
        ) : null}
      </View>
      <View style={[styles.plank, { backgroundColor: colors.line }]} />
    </View>
  );
}

function CountRow({
  label,
  value,
  colors,
  highlight = false,
  last = false,
}: {
  label: string;
  value: number;
  colors: Palette;
  highlight?: boolean;
  last?: boolean;
}) {
  return (
    <View
      style={[
        styles.row,
        !last && { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth },
        highlight && { backgroundColor: `${colors.butter}80` },
      ]}
      accessible
      accessibilityLabel={`${label} : ${value}`}
    >
      {highlight ? <Icon name="questionmark.circle" size={16} color={colors.accentDeep} /> : null}
      <Text style={[typography.subtitle, styles.rowLabel, { color: colors.text }]}>{label}</Text>
      <Text style={[styles.rowValue, { color: colors.text }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
  },
  where: {
    flex: 1,
  },
  waiting: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxl * 2,
  },
  center: {
    textAlign: 'center',
  },
  content: {
    paddingHorizontal: spacing.xl,
    gap: spacing.lg,
  },
  mascot: {
    alignSelf: 'center',
    width: 156,
    height: 156,
    marginTop: spacing.md,
  },
  disc: {
    width: 156,
    height: 156,
    borderRadius: 78,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confetti: {
    position: 'absolute',
    width: 12,
    height: 6,
    borderRadius: 2,
  },
  headline: {
    fontSize: 38,
    lineHeight: 42,
    marginTop: spacing.sm,
  },
  lead: {
    marginTop: -spacing.sm,
  },
  spines: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 3,
    height: SHELF_HEIGHT + 10,
    paddingHorizontal: spacing.xs,
  },
  spine: {
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
    alignItems: 'center',
  },
  doubt: {
    position: 'absolute',
    top: -9,
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doubtText: {
    fontFamily: fonts.display,
    fontSize: 11,
    lineHeight: 13,
  },
  more: {
    marginLeft: spacing.xs,
    alignSelf: 'center',
  },
  plank: {
    height: 4,
    borderRadius: 2,
  },
  card: {
    borderRadius: radius.md + 2,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md + 2,
  },
  rowLabel: {
    flex: 1,
  },
  rowValue: {
    fontFamily: fonts.display,
    fontSize: 22,
    lineHeight: 26,
  },
  actions: {
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
});
