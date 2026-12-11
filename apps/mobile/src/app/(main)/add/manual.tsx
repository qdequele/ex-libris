import { useMutation } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Text } from 'react-native';

import { Button } from '@/components/button';
import { FormScreen } from '@/components/form-screen';
import { TextField } from '@/components/text-field';
import { afterLibraryWrite } from '@/hooks/use-library-writes';
import { addCopy } from '@/lib/copies';
import { errorMessage } from '@/lib/error-message';
import { isbnInputState, parseAuthors, sanitizeIsbnInput } from '@/lib/isbn-input';
import { queryClient, queryKeys } from '@/lib/query-client';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { typography, useColors } from '@/theme';

/** A book outside the catalogue. Works without search (Postgres only). */
export default function ManualEntryScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ isbn?: string; title?: string; authors?: string }>();
  const { household } = useHousehold();
  const [title, setTitle] = useState(params.title ?? '');
  const [authors, setAuthors] = useState(params.authors ?? '');
  const [isbn, setIsbn] = useState(sanitizeIsbnInput(params.isbn ?? ''));
  const [location, setLocation] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const isbnState = isbnInputState(isbn);
  const titleValue = title.trim();
  const isbnError =
    isbnState.kind === 'invalid' || (submitted && isbnState.kind === 'incomplete')
      ? strings.scan.invalidIsbn
      : null;

  const add = useMutation({
    mutationFn: () =>
      addCopy({
        householdId: household.id,
        book: {
          kind: 'custom',
          title: titleValue,
          authors: parseAuthors(authors),
          isbn: isbnState.kind === 'valid' ? isbnState.isbn : null,
        },
        location: location.trim() || null,
        addedVia: isbnState.kind === 'valid' && params.isbn ? 'isbn' : 'manual',
      }),
    onSuccess: (copy) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.library(household.id) });
      void afterLibraryWrite(household.id);
      router.back();
      router.navigate({ pathname: '/library/[copyId]', params: { copyId: copy.id } });
    },
  });

  function submit() {
    setSubmitted(true);
    if (titleValue === '' || isbnError || isbnState.kind === 'incomplete') return;
    add.mutate();
  }

  return (
    <FormScreen>
      <Stack.Screen options={{ headerShown: true, title: strings.manual.title }} />
      <Text style={[typography.body, { color: colors.textMuted }]}>{strings.manual.intro}</Text>
      <TextField
        label={strings.manual.titleLabel}
        value={title}
        onChangeText={setTitle}
        autoFocus={!params.title}
        maxLength={500}
        returnKeyType="next"
        error={submitted && titleValue === '' ? strings.manual.titleRequired : null}
      />
      <TextField
        label={strings.manual.authorsLabel}
        hint={strings.manual.authorsHint}
        value={authors}
        onChangeText={setAuthors}
        autoCapitalize="words"
        returnKeyType="next"
      />
      <TextField
        label={strings.manual.isbnLabel}
        value={isbn}
        onChangeText={(text) => setIsbn(sanitizeIsbnInput(text))}
        keyboardType="numbers-and-punctuation"
        autoCorrect={false}
        autoCapitalize="characters"
        returnKeyType="next"
        error={isbnError}
      />
      <TextField
        label={strings.manual.locationLabel}
        value={location}
        onChangeText={setLocation}
        placeholder={strings.copy.locationPlaceholder}
        maxLength={200}
        returnKeyType="done"
        onSubmitEditing={submit}
      />
      {add.isError ? (
        <Text style={[typography.body, { color: colors.danger }]} accessibilityLiveRegion="polite">
          {errorMessage(add.error)}
        </Text>
      ) : null}
      <Button label={strings.manual.submit} onPress={submit} loading={add.isPending} />
    </FormScreen>
  );
}
