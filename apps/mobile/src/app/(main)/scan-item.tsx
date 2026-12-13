import type { ScanCandidate } from '@exlibris/shared';
import * as Haptics from 'expo-haptics';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { BookCover } from '@/components/book-cover';
import { BookRow } from '@/components/book-row';
import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { Sheet } from '@/components/sheet';
import { SpineCrop } from '@/components/spine-crop';
import { StateMessage } from '@/components/state-message';
import { TextField } from '@/components/text-field';
import { useBookSearch } from '@/hooks/use-book-search';
import { useScanReview, useScanSession, useScanUrls } from '@/hooks/use-scan';
import { searchErrorKind } from '@/lib/catalogue';
import { scanReviewStore } from '@/lib/scan-decisions-store';
import {
  authorsOf,
  chosenWorkFromCandidate,
  effectiveDecision,
  isUnreadable,
  workFromHit,
  type LocalDecision,
} from '@/lib/scan-review';
import { strings } from '@/strings';
import { radius, spacing, typography, useColors } from '@/theme';

/**
 * One detected book: pick a candidate by its cover, correct the text and search the catalogue
 * again, save it outside the catalogue, or ignore it. Also names an unreadable spine.
 */
export default function ScanItemSheet() {
  const colors = useColors();
  const { sessionId, itemId } = useLocalSearchParams<{ sessionId: string; itemId: string }>();
  const session = useScanSession(sessionId, { live: false });
  const review = useScanReview(sessionId);
  const item = session.data?.items.find((i) => i.id === itemId);
  const photo = session.data?.photos.find((p) => p.id === item?.photo_id);
  const urls = useScanUrls(photo ? [photo.storage_path] : []);

  const initialText = [item?.raw_title, item?.raw_author].filter(Boolean).join(' ');
  const [searching, setSearching] = useState(false);
  const [input, setInput] = useState(initialText);
  const [customTitle, setCustomTitle] = useState(item?.raw_title ?? '');
  const [customAuthors, setCustomAuthors] = useState(item?.raw_author ?? '');
  const search = useBookSearch(searching ? input : '');

  if (!item) {
    return (
      <Sheet title={strings.review.title}>
        {session.isPending ? (
          <StateMessage message={strings.common.loading} loading />
        ) : (
          <StateMessage message={strings.scanItem.notFoundItem} />
        )}
      </Sheet>
    );
  }

  const decision = effectiveDecision(item, review.decisions);
  const unreadable = isUnreadable(item);
  const photoUri = photo ? (urls.data?.get(photo.storage_path) ?? null) : null;
  const photoSize =
    photo?.width && photo.height ? { width: photo.width, height: photo.height } : null;

  function decide(next: LocalDecision) {
    void Haptics.selectionAsync();
    scanReviewStore.decide(sessionId, itemId, next);
    router.back();
  }

  function isChosen(workId: string) {
    return (
      (decision.action === 'chose_candidate' && decision.work.workId === workId) ||
      (decision.action === 'accepted' && item?.proposed_work_id === workId)
    );
  }

  function chooseCandidate(candidate: ScanCandidate) {
    if (candidate.work_id === item?.proposed_work_id && item.match_status === 'matched') {
      decide({ action: 'accepted' });
    } else {
      decide({ action: 'chose_candidate', work: chosenWorkFromCandidate(candidate) });
    }
  }

  const title = unreadable ? strings.scanItem.unreadable : (item.raw_title ?? '');
  const hasCandidates = item.candidates.length > 0;

  return (
    <Sheet title={title} scroll>
      <View style={styles.read}>
        {item.bbox ? (
          <SpineCrop
            uri={photoUri}
            bbox={item.bbox}
            photoSize={photoSize}
            maxWidth={120}
            maxHeight={200}
            accessibilityLabel={strings.scanItem.read}
          />
        ) : null}
        <View style={styles.readText}>
          <Text style={[typography.kicker, { color: colors.textMuted }]}>
            {strings.scanItem.read}
          </Text>
          {unreadable ? (
            <Text style={[typography.body, { color: colors.textMuted }]}>
              {strings.scanItem.nothingRead}
            </Text>
          ) : (
            <>
              <Text style={[typography.title, { color: colors.text }]}>{item.raw_title}</Text>
              {item.raw_author ? (
                <Text style={[typography.body, { color: colors.textMuted }]}>
                  {item.raw_author}
                </Text>
              ) : null}
            </>
          )}
          {item.bbox && item.photo_id ? (
            <Button
              label={strings.review.showPhoto}
              variant="plain"
              icon="photo"
              onPress={() =>
                router.push({
                  pathname: '/scan-photo',
                  params: { sessionId, photoId: item.photo_id ?? '', itemId: item.id },
                })
              }
            />
          ) : null}
        </View>
      </View>

      {hasCandidates ? (
        <View style={styles.block}>
          <Text style={[typography.kicker, { color: colors.textMuted }]}>
            {item.match_status === 'matched'
              ? strings.scanItem.proposed
              : strings.scanItem.candidates}
          </Text>
          <View style={styles.candidates}>
            {item.candidates.map((candidate) => {
              const chosen = isChosen(candidate.work_id);
              return (
                <Pressable
                  key={candidate.work_id}
                  onPress={() => chooseCandidate(candidate)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: chosen }}
                  accessibilityLabel={strings.scanItem.choose(candidate.title)}
                  style={({ pressed }) => [
                    styles.candidate,
                    {
                      borderColor: chosen ? colors.accent : colors.line,
                      backgroundColor: pressed ? colors.inset : 'transparent',
                    },
                  ]}
                >
                  <BookCover
                    title={candidate.title}
                    authors={candidate.authors}
                    coverId={candidate.cover_id}
                    width={84}
                  />
                  <Text style={[typography.label, { color: colors.text }]} numberOfLines={3}>
                    {candidate.title}
                  </Text>
                  <Text style={[typography.meta, { color: colors.textMuted }]} numberOfLines={2}>
                    {[candidate.authors.join(', '), candidate.first_publish_year]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                  {chosen ? (
                    <View style={styles.chosen}>
                      <Icon name="checkmark.circle.fill" size={16} color={colors.accent} />
                      <Text style={[typography.meta, { color: colors.accent }]}>
                        {strings.scanItem.chosen}
                      </Text>
                    </View>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      <View style={styles.block}>
        {searching ? (
          <>
            <TextField
              label={strings.scanItem.searchLabel}
              placeholder={strings.scanItem.searchPlaceholder}
              value={input}
              onChangeText={setInput}
              autoFocus
              autoCorrect={false}
              returnKeyType="search"
            />
            {input.trim() === '' ? (
              <Text style={[typography.meta, { color: colors.textFaint }]}>
                {strings.scanItem.searchEmpty}
              </Text>
            ) : search.isError ? (
              <StateMessage
                tone="error"
                message={strings.searchErrors[searchErrorKind(search.error)]}
                onRetry={() => void search.refetch()}
              />
            ) : search.isFetching && !search.data ? (
              <ActivityIndicator color={colors.textFaint} />
            ) : search.data && search.data.length === 0 ? (
              <Text style={[typography.body, { color: colors.textMuted }]}>
                {strings.add.noResult(search.query)}
              </Text>
            ) : (
              (search.data ?? [])
                .slice(0, 8)
                .map((hit) => (
                  <BookRow
                    key={hit.id}
                    book={hit}
                    onPress={(book) =>
                      decide({ action: 'chose_candidate', work: workFromHit(book) })
                    }
                  />
                ))
            )}
          </>
        ) : (
          <Button
            label={strings.scanItem.search}
            icon="magnifyingglass"
            variant="secondary"
            onPress={() => setSearching(true)}
          />
        )}
      </View>

      <View style={styles.block}>
        <Text style={[typography.kicker, { color: colors.textMuted }]}>
          {strings.scanItem.customSection}
        </Text>
        <Text style={[typography.meta, { color: colors.textFaint }]}>
          {strings.scanItem.customHint}
        </Text>
        <TextField
          label={strings.scanItem.customTitle}
          value={customTitle}
          onChangeText={setCustomTitle}
          autoCapitalize="sentences"
        />
        <TextField
          label={strings.scanItem.customAuthors}
          value={customAuthors}
          onChangeText={setCustomAuthors}
          autoCapitalize="words"
        />
        <Button
          label={strings.scanItem.saveCustom}
          variant="secondary"
          disabled={customTitle.trim() === ''}
          onPress={() =>
            decide({
              action: 'saved_custom',
              title: customTitle.trim(),
              authors: authorsOf(customAuthors),
            })
          }
        />
      </View>

      <View style={styles.block}>
        <Button
          label={strings.scanItem.skip}
          variant="plain"
          onPress={() => decide({ action: 'skipped' })}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  read: {
    flexDirection: 'row',
    gap: spacing.lg,
    alignItems: 'flex-start',
  },
  readText: {
    flex: 1,
    gap: spacing.xs,
    alignItems: 'flex-start',
  },
  block: {
    gap: spacing.sm,
    marginTop: spacing.xl,
  },
  candidates: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  candidate: {
    flex: 1,
    gap: spacing.xs,
    padding: spacing.sm,
    borderWidth: 1.5,
    borderRadius: radius.md,
    alignItems: 'flex-start',
  },
  chosen: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
});
