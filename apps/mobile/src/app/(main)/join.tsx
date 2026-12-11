import { router, useLocalSearchParams } from 'expo-router';
import { Alert } from 'react-native';

import { JoinInvite } from '@/components/join-invite';
import { Sheet } from '@/components/sheet';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';

/** "Rejoindre": from the library switcher, or opened by an invitation link (`token`). */
export default function JoinSheet() {
  const { token } = useLocalSearchParams<{ token?: string }>();
  const { household } = useHousehold();

  return (
    <Sheet title={strings.join.title} hint={token ? undefined : strings.join.hint} scroll>
      <JoinInvite
        initialToken={token ?? null}
        activeLibraryName={household.name}
        onCancel={() => router.back()}
        onDone={(result, preview) => {
          router.back();
          if (result.type === 'household') {
            Alert.alert(strings.join.joined(preview.household?.name ?? ''));
          } else if (result.type === 'loan' || result.type === 'gift') {
            router.navigate('/loans');
          } else {
            Alert.alert(strings.join.accepted);
          }
        }}
      />
    </Sheet>
  );
}
