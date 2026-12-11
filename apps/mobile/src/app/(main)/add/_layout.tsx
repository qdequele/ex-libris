import { Stack } from 'expo-router';

import { strings } from '@/strings';
import { typography, useColors } from '@/theme';

export default function TabStackLayout() {
  const colors = useColors();
  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: colors.bg },
        headerStyle: { backgroundColor: colors.bg },
        headerTintColor: colors.accent,
        headerTitleStyle: { fontFamily: typography.title.fontFamily, color: colors.text },
        headerShadowVisible: false,
        headerBackButtonDisplayMode: 'minimal',
        headerBackTitle: strings.common.back,
      }}
    />
  );
}
