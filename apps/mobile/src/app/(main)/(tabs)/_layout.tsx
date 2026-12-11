import { NativeTabs } from 'expo-router/native-tabs';

import { strings } from '@/strings';
import { useColors } from '@/theme';

// Without it the first route in alphabetical order (add) would open first.
export const unstable_settings = { anchor: 'library' };

/**
 * Bibliothèque, Ajouter, Prêts, Réglages. Amis is not a fifth tab: it opens from Réglages and
 * from the Prêts header, next to the loans it feeds, and keeps the bar to four.
 */
export default function TabsLayout() {
  const colors = useColors();
  return (
    <NativeTabs tintColor={colors.accent} iconColor={colors.textFaint}>
      <NativeTabs.Trigger name="library">
        <NativeTabs.Trigger.Icon
          sf={{ default: 'books.vertical', selected: 'books.vertical.fill' }}
        />
        <NativeTabs.Trigger.Label>{strings.tabs.library}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="add">
        <NativeTabs.Trigger.Icon sf={{ default: 'plus.circle', selected: 'plus.circle.fill' }} />
        <NativeTabs.Trigger.Label>{strings.tabs.add}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="loans">
        <NativeTabs.Trigger.Icon
          sf={{ default: 'arrow.left.arrow.right', selected: 'arrow.left.arrow.right' }}
        />
        <NativeTabs.Trigger.Label>{strings.tabs.loans}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="settings">
        <NativeTabs.Trigger.Icon sf={{ default: 'gearshape', selected: 'gearshape.fill' }} />
        <NativeTabs.Trigger.Label>{strings.tabs.settings}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
