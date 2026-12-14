import { ActionSheetIOS, Alert, Platform } from 'react-native';

import { strings } from '@/strings';

export type MenuOption = { label: string; onPress: () => void; destructive?: boolean };

/** A short list of actions behind one button: an action sheet on iOS, an alert elsewhere. */
export function showMenu(options: readonly MenuOption[], title?: string): void {
  if (options.length === 0) return;
  if (Platform.OS === 'ios') {
    const destructive = options.flatMap((option, index) => (option.destructive ? [index] : []));
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title,
        options: [...options.map((option) => option.label), strings.common.cancel],
        cancelButtonIndex: options.length,
        destructiveButtonIndex: destructive,
      },
      (index) => options[index]?.onPress(),
    );
    return;
  }
  Alert.alert(title ?? '', undefined, [
    ...options.map((option) => ({
      text: option.label,
      onPress: option.onPress,
      style: option.destructive ? ('destructive' as const) : ('default' as const),
    })),
    { text: strings.common.cancel, style: 'cancel' as const },
  ]);
}
