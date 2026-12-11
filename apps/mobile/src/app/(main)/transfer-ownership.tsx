import { useMutation } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { ChoiceList } from '@/components/choice-list';
import { Sheet } from '@/components/sheet';
import { afterLibrariesChanged } from '@/hooks/use-phase3';
import { errorMessage } from '@/lib/error-message';
import { leaveHousehold, transferOwnership } from '@/lib/libraries';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { spacing } from '@/theme';

/** Leaving a library one owns: hand it over to another member first, then leave. */
export default function TransferOwnershipSheet() {
  const { household, me } = useHousehold();
  const candidates = household.members.filter((m) => !m.is_managed && m.id !== me.id);
  const [selected, setSelected] = useState<string | null>(candidates[0]?.id ?? null);
  const chosen = candidates.find((m) => m.id === selected) ?? null;

  const handOver = useMutation({
    mutationFn: async (memberId: string) => {
      await transferOwnership(household.id, memberId);
      await leaveHousehold(household.id);
    },
    onSuccess: async () => {
      const name = household.name;
      router.dismissTo('/settings');
      await afterLibrariesChanged();
      Alert.alert(strings.members.left(name));
    },
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  return (
    <Sheet title={strings.members.transferTitle} hint={strings.members.transferHint} scroll>
      <ChoiceList
        choices={candidates.map((m) => ({ value: m.id, label: m.display_name }))}
        selected={selected}
        onSelect={setSelected}
      />
      <View style={styles.actions}>
        <Button
          label={
            chosen ? strings.members.transferAndLeave(chosen.display_name) : strings.members.leave
          }
          variant="primary"
          disabled={!chosen}
          loading={handOver.isPending}
          onPress={() => chosen && handOver.mutate(chosen.id)}
        />
        <Button label={strings.common.cancel} variant="plain" onPress={() => router.back()} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  actions: {
    gap: spacing.sm,
  },
});
