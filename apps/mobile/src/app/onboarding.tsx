import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FormScreen } from '@/components/form-screen';
import { ScreenTitle } from '@/components/screen-title';
import { TextField } from '@/components/text-field';
import { useMyContext } from '@/hooks/use-my-context';
import { takeAppleName } from '@/lib/apple-name';
import { errorMessage } from '@/lib/error-message';
import { renameHousehold, updateMyProfile } from '@/lib/household';
import { queryClient, queryKeys } from '@/lib/query-client';
import { cleanName } from '@/lib/validation';
import { activeHouseholdOf } from '@/providers/household';
import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

/**
 * First run: the database already created the profile, a default household and the owner
 * member at sign-up. The person confirms the two names, then lands in the library.
 */
export default function OnboardingScreen() {
  const colors = useColors();
  const { data: context } = useMyContext();
  const household = context ? activeHouseholdOf(context) : null;

  const [name, setName] = useState(() => takeAppleName() ?? context?.profile?.display_name ?? '');
  const [householdName, setHouseholdName] = useState(household?.name ?? '');
  const [submitted, setSubmitted] = useState(false);

  const cleanedName = cleanName(name);
  const cleanedHouseholdName = cleanName(householdName);

  const finish = useMutation({
    mutationFn: async () => {
      if (!cleanedName || !cleanedHouseholdName || !household) return;
      if (household.role === 'owner' && cleanedHouseholdName !== household.name) {
        await renameHousehold(household.id, cleanedHouseholdName);
      }
      // Always update the profile, even unchanged: it marks the onboarding as done.
      await updateMyProfile({ displayName: cleanedName });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.context }),
  });

  function submit() {
    setSubmitted(true);
    if (!cleanedName || !cleanedHouseholdName) return;
    finish.mutate();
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

      {/* Phase 2: the shelf-scan proposal (BRIEF §11.1) comes here, before landing in the library. */}

      {finish.isError ? (
        <Text style={[typography.body, { color: colors.danger }]} accessibilityLiveRegion="polite">
          {errorMessage(finish.error)}
        </Text>
      ) : null}
      <Button label={strings.onboarding.submit} onPress={submit} loading={finish.isPending} />
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  hero: {
    paddingTop: spacing.xxl,
  },
});
