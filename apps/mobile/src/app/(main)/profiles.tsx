import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Avatar } from '@/components/avatar';
import { Button } from '@/components/button';
import { Sheet } from '@/components/sheet';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { radius, spacing, typography, useColors } from '@/theme';

/** "Who is reading": the profiles the signed-in user can act as. */
export default function ProfilesSheet() {
  const colors = useColors();
  const { actableMembers, activeMember, me, setActiveMemberId } = useHousehold();

  return (
    <Sheet title={strings.profiles.title} hint={strings.profiles.hint}>
      <View style={styles.grid}>
        {actableMembers.map((member) => {
          const active = member.id === activeMember.id;
          const name = member.id === me.id ? strings.profiles.you : member.display_name;
          return (
            <Pressable
              key={member.id}
              onPress={() => {
                setActiveMemberId(member.id);
                router.back();
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={active ? `${name}, ${strings.profiles.current}` : name}
              style={({ pressed }) => [styles.profile, { opacity: pressed ? 0.7 : 1 }]}
            >
              <View style={[styles.ring, { borderColor: active ? colors.accent : 'transparent' }]}>
                <Avatar name={member.display_name} size={76} />
              </View>
              <Text
                style={[
                  typography.body,
                  styles.name,
                  { color: active ? colors.accent : colors.text },
                ]}
                numberOfLines={2}
              >
                {name}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Button
        label={strings.profiles.manage}
        variant="plain"
        onPress={() => {
          router.back();
          router.push('/settings/library');
        }}
      />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: spacing.xl,
  },
  profile: {
    width: 96,
    alignItems: 'center',
    gap: spacing.sm,
  },
  ring: {
    padding: 3,
    borderWidth: 2,
    borderRadius: radius.pill,
  },
  name: {
    textAlign: 'center',
  },
});
