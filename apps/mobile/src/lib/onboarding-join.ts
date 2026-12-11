import { fetchMyContext } from './household';
import { leaveHousehold, setActiveHousehold } from './libraries';
import { isUnusedDefaultLibrary } from './onboarding';
import { supabase } from './supabase';

async function countRows(table: 'copies' | 'custom_books', householdId: string): Promise<number> {
  const { count, error } = await supabase
    .from(table)
    .select('id', { count: 'exact', head: true })
    .eq('household_id', householdId);
  if (error) throw error;
  return count ?? 0;
}

/**
 * Onboarding only: the person joined `joinedId` with a code. The library created for them at
 * sign-up (`defaultId`) is removed when it is still untouched (`isUnusedDefaultLibrary`), by
 * leaving it as its last account member, and the joined library stays active. Any failure is
 * swallowed: the person then simply keeps both libraries. Returns whether it was removed.
 */
export async function dropUnusedDefaultLibrary(
  defaultId: string,
  joinedId: string,
): Promise<boolean> {
  if (defaultId === joinedId) return false;
  try {
    const context = await fetchMyContext();
    const library = context.households.find((household) => household.id === defaultId);
    if (!library || !context.households.some((household) => household.id === joinedId)) {
      return false;
    }
    const [copies, customBooks] = await Promise.all([
      countRows('copies', defaultId),
      countRows('custom_books', defaultId),
    ]);
    if (!isUnusedDefaultLibrary({ library, copies, customBooks })) return false;
    const result = await leaveHousehold(defaultId);
    if (result.active_household_id !== joinedId) await setActiveHousehold(joinedId);
    return true;
  } catch {
    return false;
  }
}
