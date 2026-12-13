import { useMutation } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import type { ReactNode } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BookCover } from '@/components/book-cover';
import { Button } from '@/components/button';
import { ReviewsSection } from '@/components/reviews-section';
import { AvailabilityBadge, FriendCopyActions } from '@/components/who-has';
import { afterReadingListsChanged, useReadingLists } from '@/hooks/use-reading-lists';
import { useFriendsWithWork } from '@/hooks/use-social';
import { errorMessage } from '@/lib/error-message';
import { parseAuthors } from '@/lib/friend-book-params';
import type { ListBook } from '@/lib/reading-list-params';
import { addToReadingList, ensureWishlist } from '@/lib/reading-lists';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { hairline, spacing, typography, useColors } from '@/theme';

/**
 * A book of a friend's library, read only: what it is, whether it is available, my request
 * (`friends_with_work` carries `can_request` and `my_request` for this copy), and the reviews.
 */
export default function FriendBookSheet() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{
    copyId: string;
    workKey: string;
    title: string;
    authors?: string;
    coverUrl?: string;
    availability?: string;
    householdId: string;
    libraryName?: string;
  }>();
  const authors = parseAuthors(params.authors);
  const coverUrl = params.coverUrl ? params.coverUrl : null;
  const copies = useFriendsWithWork(params.workKey);
  const copy = copies.data?.find((row) => row.copy_id === params.copyId) ?? null;
  const available = (copy?.availability ?? params.availability) === 'available';

  return (
    <ScrollView
      contentContainerStyle={[
        styles.content,
        { paddingBottom: Math.max(insets.bottom, spacing.lg) + spacing.xl },
      ]}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      <View style={styles.identity}>
        <BookCover uri={coverUrl} title={params.title} authors={authors} width={112} />
        <Text
          style={[typography.heading, styles.centered, { color: colors.text }]}
          accessibilityRole="header"
        >
          {params.title}
        </Text>
        <Text style={[typography.subtitle, styles.centered, { color: colors.textMuted }]}>
          {authors.length > 0 ? authors.join(', ') : strings.book.unknownAuthor}
        </Text>
        {params.libraryName ? (
          <Text style={[typography.meta, { color: colors.textFaint }]}>
            {strings.friendBook.inLibrary(params.libraryName)}
          </Text>
        ) : null}
        <AvailabilityBadge available={available} />
      </View>

      {copy ? <FriendCopyActions copy={copy} /> : null}

      <WishlistButton book={{ workKey: params.workKey, title: params.title, authors, coverUrl }} />

      <Section title={strings.reviews.section}>
        <ReviewsSection
          workKey={params.workKey}
          book={{ title: params.title, authors, coverUrl }}
        />
      </Section>
    </ScrollView>
  );
}

/** "Ajouter à mes envies": the book goes into my library's wishlist. */
function WishlistButton({ book }: { book: ListBook }) {
  const { household } = useHousehold();
  const lists = useReadingLists();
  const inWishlist = (lists.data ?? []).some(
    (list) => list.kind === 'wishlist' && list.items.some((item) => item.workKey === book.workKey),
  );
  const add = useMutation({
    mutationFn: async () => {
      const wishlistId = await ensureWishlist(household.id);
      await addToReadingList(wishlistId, [book]);
    },
    onSettled: () => afterReadingListsChanged(household.id),
    onError: (error) => Alert.alert(errorMessage(error)),
  });
  if (lists.isPending) return null;
  return (
    <Button
      label={inWishlist ? strings.wishlist.added : strings.wishlist.addMine}
      icon={inWishlist ? 'heart.fill' : 'heart'}
      variant="secondary"
      disabled={inWishlist}
      loading={add.isPending}
      onPress={() => add.mutate()}
    />
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={[styles.section, { borderTopColor: colors.line }]}>
      <Text style={[typography.kicker, { color: colors.textMuted }]} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.xl,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xl + spacing.sm,
  },
  identity: {
    alignItems: 'center',
    gap: spacing.sm,
  },
  centered: {
    textAlign: 'center',
  },
  section: {
    gap: spacing.md,
    paddingTop: spacing.lg,
    borderTopWidth: hairline,
  },
});
