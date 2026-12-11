import { Stack } from 'expo-router';

import { strings } from '@/strings';
import { typography, useColors } from '@/theme';

// A screen opened from elsewhere (a notification) gets the tab's root below it, so it has a back button.
export const unstable_settings = { anchor: 'index' };

export default function TabStackLayout() {
  const colors = useColors();
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.paper },
        headerStyle: { backgroundColor: colors.paper },
        headerTintColor: colors.wood,
        headerTitleStyle: { fontFamily: typography.title.fontFamily, color: colors.ink },
        headerShadowVisible: false,
        headerBackButtonDisplayMode: 'minimal',
        headerBackTitle: strings.common.back,
      }}
    />
  );
}
