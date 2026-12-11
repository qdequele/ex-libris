import { useMutation } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/button';
import { Sheet } from '@/components/sheet';
import { TextField } from '@/components/text-field';
import { afterLibrariesChanged } from '@/hooks/use-phase3';
import { errorMessage } from '@/lib/error-message';
import {
  createManagedProfile,
  renameHousehold,
  renameMember,
  updateMyProfile,
} from '@/lib/household';
import { createHousehold } from '@/lib/libraries';
import { queryClient, queryKeys } from '@/lib/query-client';
import { cleanName } from '@/lib/validation';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

type Kind = 'household' | 'member' | 'new-member' | 'account' | 'new-library';

const TITLES: Record<Kind, string> = {
  household: strings.editName.householdTitle,
  member: strings.editName.memberTitle,
  'new-member': strings.editName.newMemberTitle,
  account: strings.editName.accountTitle,
  'new-library': strings.libraries.createTitle,
};

/** Rename the household, a profile or the account, or create a managed profile. */
export default function EditNameSheet() {
  const colors = useColors();
  const params = useLocalSearchParams<{ kind: Kind; id?: string; name?: string }>();
  const kind: Kind = params.kind in TITLES ? params.kind : 'member';
  const { household } = useHousehold();
  const [value, setValue] = useState(params.name ?? '');
  const [submitted, setSubmitted] = useState(false);
  const name = cleanName(value);

  const save = useMutation({
    mutationFn: async (next: string) => {
      switch (kind) {
        case 'household':
          return renameHousehold(household.id, next);
        case 'account':
          return updateMyProfile({ displayName: next });
        case 'new-member':
          await createManagedProfile(household.id, next);
          return;
        case 'member':
          if (!params.id) throw new Error('Missing member id');
          return renameMember(params.id, next);
        case 'new-library':
          await createHousehold(next);
          return;
      }
    },
    onSuccess: async () => {
      if (kind === 'new-library') await afterLibrariesChanged();
      else await queryClient.invalidateQueries({ queryKey: queryKeys.context });
      router.back();
    },
  });

  function submit() {
    setSubmitted(true);
    if (name) save.mutate(name);
  }

  return (
    <Sheet
      title={TITLES[kind]}
      hint={
        kind === 'new-member'
          ? strings.editName.newMemberHint
          : kind === 'new-library'
            ? strings.libraries.createHint
            : undefined
      }
    >
      <TextField
        label={strings.editName.label}
        value={value}
        onChangeText={setValue}
        autoFocus
        maxLength={100}
        returnKeyType="done"
        onSubmitEditing={submit}
        error={submitted && !name ? strings.editName.required : null}
      />
      {save.isError ? (
        <Text style={[typography.body, { color: colors.danger }]} accessibilityLiveRegion="polite">
          {errorMessage(save.error)}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button label={strings.common.cancel} variant="plain" onPress={() => router.back()} />
        <Button label={strings.common.save} loading={save.isPending} onPress={submit} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
  },
});
