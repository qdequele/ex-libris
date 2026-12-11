import { useMutation } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Alert, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { ChoiceList } from '@/components/choice-list';
import { Sheet } from '@/components/sheet';
import { switchLibrary, useLibraryCounts } from '@/hooks/use-phase3';
import { useMyContext } from '@/hooks/use-my-context';
import { errorMessage } from '@/lib/error-message';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { spacing } from '@/theme';

/** "Mes bibliothèques": switch the active library, create one, or join one with a code. */
export default function LibrariesSheet() {
  const { household } = useHousehold();
  const { data: context } = useMyContext();
  const households = context?.households ?? [household];
  const counts = useLibraryCounts(households.map((h) => h.id));

  const change = useMutation({
    mutationFn: switchLibrary,
    onSuccess: () => router.back(),
    onError: (error) => Alert.alert(strings.libraries.switchError, errorMessage(error)),
  });

  const choices = households.map((h) => {
    const members = h.members.filter((member) => !member.is_managed).length;
    const books = counts.data?.[h.id];
    return {
      value: h.id,
      label: h.name,
      description: [
        strings.libraries.members(members),
        books === undefined ? null : strings.libraries.books(books),
      ]
        .filter(Boolean)
        .join(' · '),
    };
  });

  return (
    <Sheet title={strings.libraries.title} hint={strings.libraries.hint} scroll>
      <ChoiceList
        choices={choices}
        selected={change.isPending ? (change.variables ?? household.id) : household.id}
        onSelect={(id) => {
          if (id === household.id) router.back();
          else change.mutate(id);
        }}
      />
      <View style={styles.actions}>
        <Button
          label={strings.libraries.create}
          icon="plus"
          variant="secondary"
          disabled={change.isPending}
          onPress={() =>
            router.replace({ pathname: '/edit-name', params: { kind: 'new-library' } })
          }
        />
        <Button
          label={strings.libraries.join}
          icon="ticket"
          variant="plain"
          disabled={change.isPending}
          onPress={() => router.replace('/join')}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  actions: {
    gap: spacing.sm,
  },
});
