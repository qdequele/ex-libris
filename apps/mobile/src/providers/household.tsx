import type { HouseholdMember, MyContext, Profile } from '@exlibris/shared';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

import { preferenceKeys, readPreference, writePreference } from '@/lib/preferences';

export type Household = MyContext['households'][number];

type HouseholdValue = {
  profile: Profile;
  household: Household;
  /** The signed-in user's own member in the active household. */
  me: HouseholdMember;
  /** Profiles the user can act as: their own member and the household's managed profiles. */
  actableMembers: HouseholdMember[];
  /** "Who is reading": drives every read-status action and filter. */
  activeMember: HouseholdMember;
  setActiveMemberId: (memberId: string) => void;
  isOwner: boolean;
};

const HouseholdContext = createContext<HouseholdValue | null>(null);

export function activeHouseholdOf(context: MyContext): Household | null {
  const id = context.profile?.active_household_id;
  return context.households.find((h) => h.id === id) ?? context.households[0] ?? null;
}

type Props = {
  profile: Profile;
  household: Household;
  children: ReactNode;
};

export function HouseholdProvider({ profile, household, children }: Props) {
  const [storedMemberId, setStoredMemberId] = useState<string | null>(null);
  const storageKey = preferenceKeys.activeMember(household.id);

  useEffect(() => {
    let cancelled = false;
    void readPreference(storageKey).then((value) => {
      if (!cancelled) setStoredMemberId(value);
    });
    return () => {
      cancelled = true;
    };
  }, [storageKey]);

  const me = household.members.find((m) => m.id === household.my_member_id);
  if (!me) throw new Error('The signed-in user is not a member of the active household');

  const actableMembers = [me, ...household.members.filter((m) => m.is_managed)];
  // A stored profile that no longer exists (deleted, other household) falls back to mine.
  const activeMember = actableMembers.find((m) => m.id === storedMemberId) ?? me;

  const value: HouseholdValue = {
    profile,
    household,
    me,
    actableMembers,
    activeMember,
    setActiveMemberId: (memberId) => {
      setStoredMemberId(memberId);
      void writePreference(storageKey, memberId);
    },
    isOwner: household.role === 'owner',
  };

  return <HouseholdContext.Provider value={value}>{children}</HouseholdContext.Provider>;
}

export function useHousehold(): HouseholdValue {
  const value = useContext(HouseholdContext);
  if (!value) throw new Error('useHousehold must be used inside HouseholdProvider');
  return value;
}
