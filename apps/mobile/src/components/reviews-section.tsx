import type { WorkReview } from '@exlibris/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';

import { afterLibraryWrite } from '@/hooks/use-library-writes';
import { useWorkReviews } from '@/hooks/use-social';
import { errorMessage } from '@/lib/error-message';
import { queryClient, queryKeys } from '@/lib/query-client';
import { deleteReview, upsertReview } from '@/lib/social';
import {
  checkReview,
  commentRemaining,
  formatAverage,
  MAX_COMMENT_LENGTH,
  nextRating,
  reviewChanged,
} from '@/lib/social-state';
import { useHousehold } from '@/providers/household';
import { formatDate, strings } from '@/strings';
import { hairline, hitSlop, radius, spacing, typography, useColors } from '@/theme';

import { Button } from './button';
import { Icon } from './icon';
import { SettingsSwitch } from './settings-list';
import { TextField } from './text-field';

type Book = { title: string; authors: string[]; coverUrl: string | null };

/**
 * "Notes et avis" of a work: the active profile's rating and comment (managed profiles too), and
 * every review the caller may read (`work_reviews`: the members of my libraries, my friends).
 * `book`: the snapshot to keep when the active library has no copy of the work.
 */
export function ReviewsSection({ workKey, book }: { workKey: string; book?: Book }) {
  const colors = useColors();
  const { activeMember, me } = useHousehold();
  const reviews = useWorkReviews(workKey);

  if (reviews.isPending) return null;
  if (reviews.isError) {
    return (
      <Text style={[typography.meta, { color: colors.textFaint }]}>
        {strings.reviews.loadError} {errorMessage(reviews.error)}
      </Text>
    );
  }

  const data = reviews.data;
  const mine = data.reviews.find((review) => review.member_id === activeMember.id) ?? null;
  const others = data.reviews.filter((review) => review !== mine);
  const name = activeMember.id === me.id ? null : activeMember.display_name;

  return (
    <View style={styles.section}>
      {data.average !== null ? (
        <View style={styles.average} accessible>
          <StarsLine rating={Math.round(data.average)} />
          <Text style={[typography.meta, { color: colors.textMuted }]}>
            {strings.reviews.average(formatAverage(data.average), data.rating_count)}
          </Text>
        </View>
      ) : null}

      <ReviewForm
        // A new saved review (or another profile) starts a fresh draft.
        key={`${activeMember.id}:${mine?.updated_at ?? 'none'}`}
        memberId={activeMember.id}
        title={strings.reviews.yours(name)}
        workKey={workKey}
        saved={mine}
        book={book}
      />

      {others.length === 0 ? (
        mine ? null : (
          <Text style={[typography.body, { color: colors.textFaint }]}>{strings.reviews.none}</Text>
        )
      ) : (
        <View>
          <Text style={[typography.label, { color: colors.textMuted }]}>
            {strings.reviews.count(others.length)}
          </Text>
          {others.map((review) => (
            <ReviewRow
              key={`${review.source}:${review.member_id ?? review.user_id}:${review.created_at}`}
              review={review}
            />
          ))}
        </View>
      )}
    </View>
  );
}

function ReviewForm({
  memberId,
  title,
  workKey,
  saved,
  book,
}: {
  memberId: string;
  title: string;
  workKey: string;
  saved: WorkReview | null;
  book?: Book;
}) {
  const colors = useColors();
  const { household } = useHousehold();
  const [rating, setRating] = useState<number | null>(saved?.rating ?? null);
  const [comment, setComment] = useState(saved?.comment ?? '');
  const [isPrivate, setPrivate] = useState(saved?.private ?? false);
  const draft = { rating, comment, private: isPrivate };
  const check = checkReview(draft);
  const changed = reviewChanged(draft, saved);
  const remaining = commentRemaining(comment);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.workReviews(workKey) });
    // The library's average rating lives in its index.
    void afterLibraryWrite(household.id);
  };

  const save = useMutation({
    mutationFn: () => {
      if (!check.ok) throw new Error(check.error);
      return upsertReview({
        memberId,
        workKey,
        rating: check.rating,
        comment: check.comment,
        private: isPrivate,
        book,
      });
    },
    onSettled: refresh,
    onError: (error) => Alert.alert(errorMessage(error)),
  });
  const remove = useMutation({
    mutationFn: () => deleteReview(memberId, workKey),
    onSettled: refresh,
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  const problem = !check.ok && changed && (comment !== '' || rating !== null) ? check.error : null;

  return (
    <View style={styles.form}>
      <Text style={[typography.label, { color: colors.textMuted }]}>{title}</Text>
      <StarPicker rating={rating} onChange={setRating} />
      <TextField
        label={strings.reviews.commentLabel}
        value={comment}
        onChangeText={setComment}
        placeholder={strings.reviews.commentPlaceholder}
        multiline
        maxLength={MAX_COMMENT_LENGTH}
        error={problem === 'too_long' ? strings.reviews.tooLong : null}
      />
      <Text
        style={[
          typography.meta,
          styles.counter,
          { color: remaining < 100 ? colors.danger : colors.textFaint },
        ]}
        accessibilityLiveRegion="polite"
      >
        {strings.reviews.remaining(remaining)}
      </Text>
      <SettingsSwitch
        label={strings.reviews.private}
        hint={strings.reviews.privateHint}
        value={isPrivate}
        onValueChange={setPrivate}
      />
      <View style={styles.buttons}>
        <Button
          label={strings.reviews.save}
          loading={save.isPending}
          disabled={!changed || !check.ok}
          accessibilityHint={!check.ok && changed ? strings.reviews.empty : undefined}
          onPress={() => save.mutate()}
        />
        {saved ? (
          <Button
            label={strings.reviews.delete}
            variant="plain"
            loading={remove.isPending}
            onPress={() =>
              Alert.alert(strings.reviews.deleteTitle, undefined, [
                { text: strings.common.cancel, style: 'cancel' },
                {
                  text: strings.common.delete,
                  style: 'destructive',
                  onPress: () => remove.mutate(),
                },
              ])
            }
          />
        ) : null}
      </View>
    </View>
  );
}

/** Five stars; tapping the one already set clears the rating. */
function StarPicker({
  rating,
  onChange,
}: {
  rating: number | null;
  onChange: (rating: number | null) => void;
}) {
  const colors = useColors();
  return (
    <View
      style={styles.stars}
      accessibilityRole="adjustable"
      accessibilityLabel={strings.reviews.rating(rating)}
      accessibilityHint={strings.reviews.clearHint}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(event) => {
        const current = rating ?? 0;
        if (event.nativeEvent.actionName === 'increment') onChange(Math.min(5, current + 1));
        else onChange(current <= 1 ? null : current - 1);
      }}
    >
      {[1, 2, 3, 4, 5].map((value) => (
        <Pressable
          key={value}
          hitSlop={hitSlop}
          onPress={() => onChange(nextRating(rating, value))}
          accessibilityLabel={strings.reviews.star(value)}
          style={styles.star}
        >
          <Icon
            name={rating !== null && value <= rating ? 'star.fill' : 'star'}
            size={28}
            color={colors.accent}
          />
        </Pressable>
      ))}
    </View>
  );
}

/** A rating shown, not editable. */
export function StarsLine({ rating }: { rating: number }) {
  const colors = useColors();
  return (
    <View style={styles.starsLine} accessible accessibilityLabel={strings.reviews.rating(rating)}>
      {[1, 2, 3, 4, 5].map((value) => (
        <Icon
          key={value}
          name={value <= rating ? 'star.fill' : 'star'}
          size={14}
          color={colors.accent}
        />
      ))}
    </View>
  );
}

function ReviewRow({ review }: { review: WorkReview }) {
  const colors = useColors();
  return (
    <View style={[styles.review, { borderTopColor: colors.line }]}>
      <View style={styles.reviewHead}>
        <Text style={[typography.body, styles.flex, { color: colors.text }]} numberOfLines={1}>
          {review.author_name}
        </Text>
        <Badge label={strings.reviews.source[review.source]} />
        {review.private ? <Badge label={strings.reviews.privateBadge} /> : null}
      </View>
      {review.rating ? <StarsLine rating={review.rating} /> : null}
      {review.comment ? (
        <Text style={[typography.body, { color: colors.text }]}>{review.comment}</Text>
      ) : null}
      <Text style={[typography.meta, { color: colors.textFaint }]}>
        {formatDate(review.updated_at)}
      </Text>
    </View>
  );
}

function Badge({ label }: { label: string }) {
  const colors = useColors();
  return (
    <View style={[styles.badge, { backgroundColor: colors.accentWash }]}>
      <Text style={[typography.label, { color: colors.accent }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: spacing.lg,
  },
  average: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  form: {
    gap: spacing.sm,
  },
  counter: {
    alignSelf: 'flex-end',
  },
  buttons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  stars: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  star: {
    padding: 2,
  },
  starsLine: {
    flexDirection: 'row',
    gap: 2,
  },
  review: {
    gap: spacing.xs,
    paddingVertical: spacing.md,
    borderTopWidth: hairline,
  },
  reviewHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  flex: {
    flex: 1,
  },
  badge: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 1,
    borderRadius: radius.sm,
  },
});
