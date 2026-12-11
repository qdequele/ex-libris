import { useMutation, useQuery } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, type ReactElement } from 'react';
import { Alert, FlatList, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/button';
import { Chip } from '@/components/chip';
import { PhotoStateChip } from '@/components/photo-state-chip';
import { ScanItemRow } from '@/components/scan-item-row';
import { StateMessage } from '@/components/state-message';
import { TextField } from '@/components/text-field';
import { afterLibraryWrite } from '@/hooks/use-library-writes';
import {
  mergeSessionPhotos,
  useScanReview,
  useScanSession,
  useScanUrls,
  useSessionJobs,
  type SessionPhoto,
} from '@/hooks/use-scan';
import { errorMessage } from '@/lib/error-message';
import { fetchLocations } from '@/lib/library';
import { queryClient, queryKeys } from '@/lib/query-client';
import { retryScanPhoto } from '@/lib/scan-actions';
import { attachSpineCovers } from '@/lib/custom-covers';
import { cancelScanSession, commitScanSession } from '@/lib/scan-api';
import type { Size } from '@/lib/scan-crop';
import { scanReviewStore } from '@/lib/scan-decisions-store';
import { scanQueue } from '@/lib/scan-queue';
import {
  addsCopy,
  buildDecisionsPayload,
  cleanLocation,
  groupReviewItems,
  reviewCounts,
  type ReviewEntry,
} from '@/lib/scan-review';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { hairline, radius, spacing, typography, useColors } from '@/theme';

type Row =
  | { kind: 'section'; key: string; title: string; hint?: string; message?: string }
  | { kind: 'item'; key: string; entry: ReviewEntry; mode: 'check' | 'open'; fallback?: string };

/** Shelf scan, review (BRIEF §6.5): usable as soon as the first photo is analysed. */
export default function ScanReviewScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { household } = useHousehold();
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const session = useScanSession(sessionId);
  const jobs = useSessionJobs(sessionId);
  const review = useScanReview(sessionId);
  const bundle = session.data;
  const items = useMemo(() => bundle?.items ?? [], [bundle]);
  const photos = mergeSessionPhotos(jobs, bundle?.photos ?? []);
  const urls = useScanUrls(
    photos.map((photo) => photo.storagePath).filter((path): path is string => path !== null),
  );
  const locations = useQuery({
    queryKey: queryKeys.locations(household.id),
    queryFn: () => fetchLocations(household.id),
  });

  const sections = useMemo(
    () => groupReviewItems(items, review.decisions),
    [items, review.decisions],
  );
  const counts = reviewCounts(sections, review.decisions);
  const location = review.location ?? bundle?.session?.location ?? '';

  const photoInfo = useMemo(() => {
    const map = new Map<string, { uri: string | null; size: Size | null }>();
    for (const photo of photos) {
      map.set(photo.photoId, {
        uri: photo.storagePath ? (urls.data?.get(photo.storagePath) ?? null) : null,
        size: photo.size,
      });
    }
    return map;
  }, [photos, urls.data]);

  const done = photos.filter((photo) => photo.display.state === 'done').length;
  const failed = photos.filter((photo) => photo.display.state === 'error');
  const pending = photos.length - done - failed.length;

  const toggle = useCallback(
    (entry: ReviewEntry) => {
      void Haptics.selectionAsync();
      const next = addsCopy(entry.decision) ? { action: 'skipped' as const } : null;
      // Unchecking stores `skipped`; checking again restores the default (or `accepted` for an
      // item skipped by default, such as a book already owned).
      if (next) scanReviewStore.decide(sessionId, entry.item.id, next);
      else {
        const accepted = entry.item.proposed_work_id !== null;
        scanReviewStore.decide(sessionId, entry.item.id, accepted ? { action: 'accepted' } : null);
      }
    },
    [sessionId],
  );
  const open = useCallback(
    (entry: ReviewEntry) =>
      router.push({ pathname: '/scan-item', params: { sessionId, itemId: entry.item.id } }),
    [sessionId],
  );

  const commit = useMutation({
    mutationFn: async () => {
      // Books saved hors catalogue get their spine, cut from the shelf photo, as cover.
      const decisions = await attachSpineCovers(
        household.id,
        buildDecisionsPayload(items, review.decisions),
        items,
        bundle?.photos ?? [],
      );
      return commitScanSession(sessionId, cleanLocation(location), decisions);
    },
    onSuccess: (result) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      scanQueue.forgetSession(sessionId);
      scanReviewStore.forget(sessionId);
      void queryClient.invalidateQueries({ queryKey: queryKeys.library(household.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.openScans(household.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.locations(household.id) });
      void afterLibraryWrite(household.id);
      router.replace({
        pathname: '/scan-summary',
        params: { result: JSON.stringify(result), location: cleanLocation(location) ?? '' },
      });
    },
  });

  const cancel = useMutation({
    mutationFn: () => cancelScanSession(sessionId),
    onSuccess: () => {
      scanQueue.forgetSession(sessionId);
      scanReviewStore.forget(sessionId);
      void queryClient.invalidateQueries({ queryKey: queryKeys.openScans(household.id) });
      router.back();
    },
  });

  function confirmCancel() {
    Alert.alert(strings.review.cancelTitle, strings.review.cancelMessage, [
      { text: strings.common.cancel, style: 'cancel' },
      { text: strings.review.cancelConfirm, style: 'destructive', onPress: () => cancel.mutate() },
    ]);
  }

  const rows = useMemo(() => {
    const list: Row[] = [];
    const add = (
      entries: ReviewEntry[],
      mode: 'check' | 'open',
      fallback?: (i: number) => string,
    ) =>
      entries.forEach((entry, index) =>
        list.push({
          kind: 'item',
          key: entry.item.id,
          entry,
          mode,
          fallback: fallback?.(index + 1),
        }),
      );
    if (sections.found.length > 0) {
      list.push({ kind: 'section', key: 'found', title: strings.review.found });
      add(sections.found, 'check');
    }
    if (sections.toClarify.length > 0) {
      list.push({
        kind: 'section',
        key: 'clarify',
        title: strings.review.toClarify,
        hint: strings.review.toClarifyHint,
      });
      add(sections.toClarify, 'open');
    }
    if (sections.notFound.length > 0) {
      const titles = sections.notFound
        .map((entry) => entry.item.raw_title)
        .filter((title): title is string => !!title)
        .map((title) => `« ${title} »`)
        .join(', ');
      list.push({
        kind: 'section',
        key: 'not-found',
        title: strings.review.notFound,
        message: strings.review.notFoundMessage(titles),
        hint: strings.review.notFoundHint,
      });
      add(sections.notFound, 'open');
    }
    if (sections.unreadable.length > 0) {
      list.push({
        kind: 'section',
        key: 'unreadable',
        title: strings.review.unreadable(sections.unreadable.length),
        hint: strings.review.unreadableHint,
      });
      add(sections.unreadable, 'open', strings.review.unreadableItem);
    }
    if (sections.owned.length > 0) {
      list.push({
        kind: 'section',
        key: 'owned',
        title: strings.review.owned,
        hint: strings.review.ownedHint,
      });
      add(sections.owned, 'check');
    }
    return list;
  }, [sections]);

  const status = bundle?.session?.status;
  let empty: ReactElement | null = null;
  if (session.isPending) {
    empty = <StateMessage message={strings.common.loading} loading />;
  } else if (session.isError && !bundle) {
    empty = (
      <StateMessage
        tone="error"
        message={strings.review.loadError}
        hint={errorMessage(session.error)}
        onRetry={() => void session.refetch()}
      />
    );
  } else if (status === 'completed') {
    empty = <StateMessage message={strings.review.completed} />;
  } else if (status === 'cancelled' || (!bundle?.session && jobs.length === 0)) {
    empty = <StateMessage message={strings.review.notFoundSession} />;
  } else if (done === 0 && items.length === 0 && pending > 0) {
    empty = <StateMessage message={strings.review.waitingFirst} loading />;
  } else if (items.length === 0 || rows.length === 0) {
    empty = <StateMessage message={strings.review.emptyTitle} hint={strings.review.emptyHint} />;
  }

  const closed = status === 'completed' || status === 'cancelled';
  const canCommit = !closed && !!bundle?.session && pending === 0 && !commit.isPending;

  const header = (
    <View style={styles.header}>
      <Text style={[typography.kicker, { color: colors.textMuted }]}>{strings.review.kicker}</Text>
      <Text style={[typography.heading, { color: colors.text }]} accessibilityRole="header">
        {strings.review.title}
      </Text>
      <Text style={[typography.body, { color: colors.textMuted }]} accessibilityLiveRegion="polite">
        {pending > 0 ? strings.review.progress(done, photos.length) : strings.review.allDone(done)}
      </Text>
      {photos.length > 0 ? (
        <PhotoStrip sessionId={sessionId} photos={photos} urls={urls.data} />
      ) : null}
      {failed.length > 0 ? (
        <Text style={[typography.body, { color: colors.danger }]}>
          {strings.review.photoErrors(failed.length)}
        </Text>
      ) : null}
      {!closed ? (
        <View style={styles.headerActions}>
          <Button
            label={strings.review.addPhotos}
            icon="camera"
            variant="secondary"
            style={styles.flex}
            onPress={() => router.push({ pathname: '/scan-capture', params: { sessionId } })}
          />
          <Button
            label={strings.review.addForgotten}
            icon="plus"
            variant="secondary"
            style={styles.flex}
            onPress={() => router.push({ pathname: '/scan-add', params: { sessionId } })}
          />
        </View>
      ) : null}
      {!closed && bundle?.session ? (
        <View style={styles.location}>
          <TextField
            label={strings.review.locationLabel}
            hint={strings.review.locationHint}
            placeholder={strings.review.locationPlaceholder}
            value={location}
            onChangeText={(value) => scanReviewStore.setLocation(sessionId, value)}
            autoCapitalize="sentences"
            returnKeyType="done"
          />
          {locations.data && locations.data.length > 0 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View style={styles.chips}>
                {locations.data.slice(0, 12).map((value) => (
                  <Chip
                    key={value}
                    label={value}
                    selected={value === location.trim()}
                    onPress={() => scanReviewStore.setLocation(sessionId, value)}
                  />
                ))}
              </View>
            </ScrollView>
          ) : null}
        </View>
      ) : null}
      {sections.duplicateCount > 0 ? (
        <Text style={[typography.meta, { color: colors.textFaint }]}>
          {strings.review.duplicates(sections.duplicateCount)}
        </Text>
      ) : null}
    </View>
  );

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <Stack.Screen options={{ title: '' }} />
      <FlatList
        data={empty ? [] : rows}
        keyExtractor={(row) => row.key}
        ListHeaderComponent={header}
        ListEmptyComponent={empty ?? undefined}
        renderItem={({ item: row }) =>
          row.kind === 'section' ? (
            <View style={[styles.section, { borderTopColor: colors.line }]}>
              <Text
                style={[typography.kicker, { color: colors.textMuted }]}
                accessibilityRole="header"
              >
                {row.title}
              </Text>
              {row.message ? (
                <Text style={[typography.message, { color: colors.text }]}>{row.message}</Text>
              ) : null}
              {row.hint ? (
                <Text style={[typography.meta, { color: colors.textFaint }]}>{row.hint}</Text>
              ) : null}
            </View>
          ) : (
            <ItemRow
              row={row}
              info={photoInfo.get(row.entry.item.photo_id ?? '')}
              onToggle={toggle}
              onOpen={open}
            />
          )
        }
        contentContainerStyle={{ paddingBottom: spacing.xxl }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
      />
      {!closed && bundle?.session ? (
        <View
          style={[
            styles.footer,
            {
              borderTopColor: colors.line,
              backgroundColor: colors.surface,
              paddingBottom: insets.bottom + spacing.md,
            },
          ]}
        >
          {pending > 0 ? (
            <Text style={[typography.meta, { color: colors.textMuted }]}>
              {strings.review.stillAnalysing}
            </Text>
          ) : counts.unsettled > 0 ? (
            <Text style={[typography.meta, { color: colors.textMuted }]}>
              {strings.review.unsettled(counts.unsettled)}
            </Text>
          ) : null}
          {commit.isError ? (
            <Text style={[typography.meta, { color: colors.danger }]} accessibilityRole="alert">
              {errorMessage(commit.error)}
            </Text>
          ) : null}
          <Button
            label={
              commit.isPending ? strings.review.committing : strings.review.commit(counts.toAdd)
            }
            loading={commit.isPending}
            disabled={!canCommit}
            onPress={() => commit.mutate()}
          />
          <Button
            label={strings.review.cancel}
            variant="plain"
            disabled={cancel.isPending || commit.isPending}
            onPress={confirmCancel}
          />
        </View>
      ) : null}
    </View>
  );
}

function ItemRow({
  row,
  info,
  onToggle,
  onOpen,
}: {
  row: Extract<Row, { kind: 'item' }>;
  info: { uri: string | null; size: Size | null } | undefined;
  onToggle: (entry: ReviewEntry) => void;
  onOpen: (entry: ReviewEntry) => void;
}) {
  return (
    <ScanItemRow
      entry={row.entry}
      photoUri={info?.uri ?? null}
      photoSize={info?.size ?? null}
      mode={row.mode}
      fallbackTitle={row.fallback}
      onPress={row.mode === 'check' ? onToggle : onOpen}
      onOpen={onOpen}
    />
  );
}

function PhotoStrip({
  sessionId,
  photos,
  urls,
}: {
  sessionId: string;
  photos: SessionPhoto[];
  urls: Map<string, string> | undefined;
}) {
  const colors = useColors();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      <View style={styles.strip}>
        {photos.map((photo, index) => {
          const uri =
            photo.localUri ?? (photo.storagePath ? (urls?.get(photo.storagePath) ?? null) : null);
          const label = strings.capture.photoLabel(
            index + 1,
            strings.photoState[photo.display.state],
          );
          return (
            <View key={photo.photoId} style={styles.stripItem}>
              <Pressable
                onPress={() =>
                  photo.display.state === 'done'
                    ? router.push({
                        pathname: '/scan-photo',
                        params: { sessionId, photoId: photo.photoId },
                      })
                    : photo.display.retry
                      ? void retryScanPhoto(photo.photoId, photo.display.retry)
                      : undefined
                }
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityHint={
                  photo.display.state === 'done'
                    ? strings.review.showPhoto
                    : photo.display.retry
                      ? strings.capture.retry
                      : undefined
                }
              >
                {uri ? (
                  <Image source={{ uri }} style={styles.stripImage} contentFit="cover" />
                ) : (
                  <View style={[styles.stripImage, { backgroundColor: colors.inset }]} />
                )}
              </Pressable>
              <PhotoStateChip state={photo.display.state} progress={photo.progress} />
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  header: {
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
  },
  headerActions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  location: {
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  chips: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  strip: {
    flexDirection: 'row',
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  stripItem: {
    gap: spacing.xs,
    alignItems: 'flex-start',
  },
  stripImage: {
    width: 88,
    height: 66,
    borderRadius: radius.md,
  },
  section: {
    gap: spacing.xs,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xl,
    paddingBottom: spacing.sm,
    borderTopWidth: hairline,
  },
  footer: {
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    borderTopWidth: hairline,
  },
});
