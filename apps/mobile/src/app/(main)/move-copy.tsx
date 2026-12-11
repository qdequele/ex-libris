import { useMutation } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { Alert } from 'react-native';

import { ChoiceList } from '@/components/choice-list';
import { Sheet } from '@/components/sheet';
import { afterLibraryWrite, updateCachedLibrary } from '@/hooks/use-library-writes';
import { useMyContext } from '@/hooks/use-my-context';
import { moveCopy } from '@/lib/copies';
import { errorMessage } from '@/lib/error-message';
import { queryClient, queryKeys } from '@/lib/query-client';
import { strings } from '@/strings';

/** "Déplacer vers une autre bibliothèque": one of my other libraries (`move_copy`). */
export default function MoveCopySheet() {
  const { copyId, householdId, title } = useLocalSearchParams<{
    copyId: string;
    householdId: string;
    title?: string;
  }>();
  const { data: context } = useMyContext();
  const targets = (context?.households ?? []).filter((h) => h.id !== householdId);

  const move = useMutation({
    mutationFn: (target: string) => moveCopy(copyId, target),
    onSuccess: (_result, target) => {
      updateCachedLibrary(householdId, (items) => items.filter((doc) => doc.copy_id !== copyId));
      void queryClient.invalidateQueries({ queryKey: queryKeys.copy(copyId) });
      void afterLibraryWrite(householdId);
      void afterLibraryWrite(target);
      const name = targets.find((h) => h.id === target)?.name ?? '';
      // Close the sheet, then the copy: it is no longer in this library.
      router.back();
      router.back();
      Alert.alert(strings.copy.moved(name));
    },
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  return (
    <Sheet title={strings.copy.moveTitle} hint={strings.copy.moveHint(title ?? '')} scroll>
      <ChoiceList
        choices={targets.map((h) => ({ value: h.id, label: h.name }))}
        selected={move.isPending ? (move.variables ?? '') : ''}
        onSelect={(id) => {
          if (!move.isPending) move.mutate(id);
        }}
      />
    </Sheet>
  );
}
