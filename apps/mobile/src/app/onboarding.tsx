import { useMutation } from '@tanstack/react-query';
import type { AcceptInviteResult } from '@exlibris/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FormScreen } from '@/components/form-screen';
import { JoinInvite } from '@/components/join-invite';
import { ScreenTitle } from '@/components/screen-title';
import { TextField } from '@/components/text-field';
import { useMyContext } from '@/hooks/use-my-context';
import { afterLibrariesChanged } from '@/hooks/use-phase3';
import { takeAppleName } from '@/lib/apple-name';
import { errorMessage } from '@/lib/error-message';
import { dropUnusedDefaultLibrary } from '@/lib/onboarding-join';
import { requestScanAfterOnboarding, takePendingScanStart } from '@/lib/onboarding';
import { pendingInvite } from '@/lib/pending-invite';
import { renameHousehold, updateMyProfile } from '@/lib/household';
import { queryClient, queryKeys } from '@/lib/query-client';
import { cleanName } from '@/lib/validation';
import { activeHouseholdOf } from '@/providers/household';
import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

/**
 * First run: the database already created the profile, a default household and the owner
 * member at sign-up. The person confirms the two names, is offered the shelf scan (BRIEF §11.1,
 * skippable), then lands in the library, or in the scan.
 */
export default function OnboardingScreen() {
  const colors = useColors();
  const { data: context } = useMyContext();
  const household = context ? activeHouseholdOf(context) : null;

  const [name, setName] = useState(() => takeAppleName() ?? context?.profile?.display_name ?? '');
  const [householdName, setHouseholdName] = useState(household?.name ?? '');
  // The library created at sign-up, before a code may make another one active.
  const [defaultLibraryId] = useState(() => household?.id ?? null);
  const [submitted, setSubmitted] = useState(false);
  // An invitation link opened before signing up goes straight to the invitation.
  const [inviteToken] = useState(() => pendingInvite.take());
  const [step, setStep] = useState<'names' | 'scan' | 'join'>(inviteToken ? 'join' : 'names');

  const cleanedName = cleanName(name);
  const cleanedHouseholdName = cleanName(householdName);

  const finish = useMutation({
    mutationFn: async () => {
      if (!cleanedName || !cleanedHouseholdName || !household) return;
      if (household.role === 'owner' && cleanedHouseholdName !== household.name) {
        await renameHousehold(household.id, cleanedHouseholdName);
      }
      // Also marks the onboarding as done (`onboarded_at`).
      await updateMyProfile({ displayName: cleanedName, onboarded: true });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.context }),
    onError: () => {
      takePendingScanStart();
    },
  });

  function submit() {
    setSubmitted(true);
    if (!cleanedName || !cleanedHouseholdName) return;
    setStep('scan');
  }

  const joined = useMutation({
    mutationFn: async (result: AcceptInviteResult) => {
      // Joining someone's library: the still empty library created at sign-up would only be in
      // the way. Best effort, the person keeps both if it fails.
      const defaultId = defaultLibraryId ?? household?.id;
      if (result.type === 'household' && result.household_id && defaultId) {
        if (await dropUnusedDefaultLibrary(defaultId, result.household_id)) {
          await afterLibrariesChanged();
        }
      }
      // The invitation chose the library: only the person's name is left to confirm.
      const displayName = cleanedName ?? context?.profile?.display_name;
      await updateMyProfile({ displayName: displayName || undefined, onboarded: true });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.context }),
  });

  function complete(scan: boolean) {
    if (scan) requestScanAfterOnboarding();
    finish.mutate();
  }

  if (step === 'join') {
    return (
      <FormScreen padTop>
        <View style={styles.hero}>
          <ScreenTitle
            kicker={strings.onboarding.kicker}
            title={strings.join.title}
            intro={strings.join.hint}
          />
        </View>
        {joined.isError ? (
          <Text
            style={[typography.body, { color: colors.danger }]}
            accessibilityLiveRegion="polite"
          >
            {errorMessage(joined.error)}
          </Text>
        ) : null}
        <JoinInvite
          initialToken={inviteToken}
          activeLibraryName={household?.name ?? null}
          onCancel={() => setStep('names')}
          onDone={(result) => joined.mutate(result)}
        />
      </FormScreen>
    );
  }

  if (step === 'scan') {
    return (
      <FormScreen padTop>
        <View style={styles.hero}>
          <ScreenTitle
            kicker={strings.onboardingScan.kicker}
            title={strings.onboardingScan.title}
            intro={strings.onboardingScan.intro}
          />
        </View>
        <Text style={[typography.body, { color: colors.textMuted }]}>
          {strings.onboardingScan.detail}
        </Text>
        {finish.isError ? (
          <Text
            style={[typography.body, { color: colors.danger }]}
            accessibilityLiveRegion="polite"
          >
            {errorMessage(finish.error)}
          </Text>
        ) : null}
        <Button
          label={strings.onboardingScan.start}
          icon="camera"
          onPress={() => complete(true)}
          loading={finish.isPending}
        />
        <Button
          label={strings.onboardingScan.later}
          variant="secondary"
          disabled={finish.isPending}
          onPress={() => complete(false)}
        />
        <Button
          label={strings.onboardingScan.back}
          variant="plain"
          disabled={finish.isPending}
          onPress={() => setStep('names')}
        />
      </FormScreen>
    );
  }

  return (
    <FormScreen padTop>
      <View style={styles.hero}>
        <ScreenTitle
          kicker={strings.onboarding.kicker}
          title={strings.onboarding.title}
          intro={strings.onboarding.intro}
        />
      </View>
      <TextField
        label={strings.onboarding.nameLabel}
        hint={strings.onboarding.nameHint}
        value={name}
        onChangeText={setName}
        autoComplete="given-name"
        textContentType="givenName"
        returnKeyType="next"
        maxLength={100}
        error={submitted && !cleanedName ? strings.onboarding.nameRequired : null}
      />
      <TextField
        label={strings.onboarding.householdLabel}
        hint={strings.onboarding.householdHint}
        value={householdName}
        onChangeText={setHouseholdName}
        editable={household?.role === 'owner'}
        returnKeyType="done"
        onSubmitEditing={submit}
        maxLength={100}
        error={submitted && !cleanedHouseholdName ? strings.onboarding.nameRequired : null}
      />

      <Button label={strings.common.continue} onPress={submit} />
      <Button
        label={strings.join.entry}
        variant="plain"
        icon="ticket"
        onPress={() => setStep('join')}
      />
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  hero: {
    paddingTop: spacing.xxl,
  },
});
