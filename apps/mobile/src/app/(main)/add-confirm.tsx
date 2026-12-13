import { useMutation, useQuery } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { BookCover } from '@/components/book-cover';
import { Button } from '@/components/button';
import { Chip } from '@/components/chip';
import { Sheet } from '@/components/sheet';
import { StateMessage } from '@/components/state-message';
import { TextField } from '@/components/text-field';
import { WhoHasSection } from '@/components/who-has';
import { afterLibraryWrite } from '@/hooks/use-library-writes';
import { decodeConfirmBook } from '@/lib/add-params';
import { addCopy, type Copy } from '@/lib/copies';
import { errorMessage } from '@/lib/error-message';
import { fetchLocations } from '@/lib/library';
import { queryClient, queryKeys } from '@/lib/query-client';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { hairline, spacing, typography, useColors } from '@/theme';

/** Confirmation before adding a catalogue work (from the search or an ISBN). */
export default function AddConfirmSheet() {
  const colors = useColors();
  const params = useLocalSearchParams<{ book: string; via: 'search' | 'isbn'; owned?: string }>();
  const book = decodeConfirmBook(params.book);
  const { household } = useHousehold();
  const [location, setLocation] = useState('');
  const [added, setAdded] = useState<Copy | null>(null);

  const locations = useQuery({
    queryKey: queryKeys.locations(household.id),
    queryFn: () => fetchLocations(household.id),
  });

  const add = useMutation({
    mutationFn: () => {
      if (!book) throw new Error('No book to add');
      return addCopy({
        householdId: household.id,
        book,
        location: location.trim() || null,
        addedVia: params.via === 'isbn' ? 'isbn' : 'search',
      });
    },
    onSuccess: (copy) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setAdded(copy);
      void queryClient.invalidateQueries({ queryKey: queryKeys.library(household.id) });
      void afterLibraryWrite(household.id);
    },
  });

  if (!book) {
    return (
      <Sheet title={strings.confirm.title}>
        <StateMessage tone="error" message={strings.errors.unknown} />
      </Sheet>
    );
  }

  const authors = book.authors.length > 0 ? book.authors.join(', ') : strings.book.unknownAuthor;

  return (
    <Sheet title={added ? strings.confirm.added : strings.confirm.title} scroll>
      <View style={styles.book}>
        <BookCover uri={book.coverUrl} title={book.title} authors={book.authors} width={72} />
        <View style={styles.bookText}>
          <Text style={[typography.title, { color: colors.text }]} numberOfLines={3}>
            {book.title}
          </Text>
          <Text style={[typography.body, { color: colors.textMuted }]} numberOfLines={2}>
            {authors}
          </Text>
          {book.isbn ? (
            <Text style={[typography.meta, { color: colors.textFaint }]}>
              {strings.copy.isbn} {book.isbn}
            </Text>
          ) : null}
        </View>
      </View>

      {added ? (
        <>
          <Text style={[typography.body, { color: colors.textMuted }]}>
            {strings.confirm.addedHint}
          </Text>
          <Button
            label={strings.confirm.viewCopy}
            onPress={() => {
              // Close this sheet and the Ajouter modal below it, then open the book over the
              // library: otherwise it would open inside the modal.
              router.dismissAll();
              router.push({ pathname: '/library/[copyId]', params: { copyId: added.id } });
            }}
          />
          <Button
            label={strings.confirm.keepAdding}
            variant="plain"
            onPress={() => router.back()}
          />
        </>
      ) : (
        <>
          {params.owned === '1' ? (
            <Text style={[typography.body, { color: colors.accent }]}>
              {strings.confirm.alreadyOwned}
            </Text>
          ) : null}
          <TextField
            label={strings.confirm.locationLabel}
            value={location}
            onChangeText={setLocation}
            placeholder={strings.copy.locationPlaceholder}
            maxLength={200}
            returnKeyType="done"
          />
          {locations.data && locations.data.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.suggestions}
            >
              {locations.data.map((value) => (
                <Chip
                  key={value}
                  label={value}
                  selected={location.trim() === value}
                  onPress={() => setLocation(location.trim() === value ? '' : value)}
                />
              ))}
            </ScrollView>
          ) : null}
          {add.isError ? (
            <Text
              style={[typography.body, { color: colors.danger }]}
              accessibilityLiveRegion="polite"
            >
              {errorMessage(add.error)}
            </Text>
          ) : null}
          <Button
            label={add.isPending ? strings.confirm.adding : strings.confirm.submit}
            loading={add.isPending}
            onPress={() => add.mutate()}
          />
          {book.olWorkId ? (
            <View style={[styles.whoHas, { borderTopColor: colors.line }]}>
              <Text
                style={[typography.kicker, { color: colors.textMuted }]}
                accessibilityRole="header"
              >
                {strings.whoHas.section}
              </Text>
              <WhoHasSection workKey={`ol:${book.olWorkId}`} />
            </View>
          ) : null}
        </>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  whoHas: {
    gap: spacing.sm,
    paddingTop: spacing.lg,
    borderTopWidth: hairline,
  },
  book: {
    flexDirection: 'row',
    gap: spacing.lg,
  },
  bookText: {
    flex: 1,
    gap: spacing.xs,
  },
  suggestions: {
    gap: spacing.sm,
  },
});
