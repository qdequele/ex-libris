import AsyncStorage from '@react-native-async-storage/async-storage';

/** Small UI preferences kept on the device (never anything sensitive). */
export const preferenceKeys = {
  libraryView: 'exlibris.libraryView',
  librarySort: 'exlibris.librarySort',
  listSort: 'exlibris.listSort',
  activeMember: (householdId: string) => `exlibris.activeMember.${householdId}`,
};

export async function readPreference(key: string): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(key);
  } catch {
    return null;
  }
}

export async function writePreference(key: string, value: string): Promise<void> {
  try {
    await AsyncStorage.setItem(key, value);
  } catch (error) {
    console.warn(`Could not save the preference ${key}`, error);
  }
}
