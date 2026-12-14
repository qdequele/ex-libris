import { useMutation } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/avatar';
import { Button } from '@/components/button';
import { DisclosureRow, RowGroup } from '@/components/disclosure';
import { Icon } from '@/components/icon';
import { useReadingLists } from '@/hooks/use-reading-lists';
import { useFriends, useMemberReads, useMyLoans } from '@/hooks/use-phase3';
import { useFriendRequests } from '@/hooks/use-social';
import { deleteAvatarFile, pickAvatar, uploadAvatar, type AvatarSource } from '@/lib/avatar';
import { errorMessage } from '@/lib/error-message';
import { updateMyProfile } from '@/lib/household';
import { segmentLoans } from '@/lib/loan-state';
import { allLoans } from '@/lib/loans';
import { showMenu, type MenuOption } from '@/lib/menu';
import { queryClient, queryKeys } from '@/lib/query-client';
import { readingTotals } from '@/lib/reading-stats';
import { useHousehold } from '@/providers/household';
import { useSession } from '@/providers/session';
import { strings } from '@/strings';
import { type Palette, radius, spacing, typography, useColors } from '@/theme';

const numberFormat = new Intl.NumberFormat('fr-FR');

/**
 * "Profil", opened from the avatar next to "+" in the library's top bar: who I am (photo, name,
 * active library), what I have read, four doors (loans, lists, wishes, friends), then a few
 * settings rows. Everything detailed is one tap further.
 */
export default function ProfileScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { session, signOut } = useSession();
  const { profile, household, me, isOwner, actableMembers, activeMember } = useHousehold();
  const members = household.members.filter((member) => !member.is_managed).length;

  const friends = useFriends();
  const readingLists = useReadingLists();
  const requests = useFriendRequests();
  const incoming = requests.data?.incoming.length ?? 0;
  const loans = useMyLoans();
  const loanLists = loans.data ? segmentLoans(allLoans(loans.data)) : null;
  const reads = useMemberReads(activeMember.id);
  const totals = reads.data ? readingTotals(reads.data, new Date().getFullYear()) : null;
  const wishlist = readingLists.data?.find((list) => list.kind === 'wishlist');
  const listCount = readingLists.data?.filter((list) => list.kind !== 'wishlist').length;
  const readerName = activeMember.id === me.id ? null : activeMember.display_name;

  // The photo: picked, resized and uploaded, then its URL goes on the profile. '' removes it.
  const photo = useMutation({
    mutationFn: async (source: AvatarSource | 'remove') => {
      const previous = profile.avatar_url;
      if (source === 'remove') {
        await updateMyProfile({ avatarUrl: '' });
      } else {
        const uri = await pickAvatar(source);
        if (!uri) return;
        await updateMyProfile({ avatarUrl: await uploadAvatar(profile.id, uri) });
      }
      void deleteAvatarFile(previous);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.context }),
    onError: (error) =>
      Alert.alert(
        strings.settings.photoError,
        error instanceof Error && error.message === 'camera_denied'
          ? strings.settings.cameraDenied
          : errorMessage(error),
      ),
  });

  function changePhoto() {
    const options: MenuOption[] = [
      { label: strings.settings.takePhoto, onPress: () => photo.mutate('camera') },
      { label: strings.settings.choosePhoto, onPress: () => photo.mutate('library') },
    ];
    if (profile.avatar_url) {
      options.push({
        label: strings.settings.removePhoto,
        destructive: true,
        onPress: () => photo.mutate('remove'),
      });
    }
    showMenu(options);
  }

  function confirmSignOut() {
    Alert.alert(strings.settings.signOutTitle, strings.settings.signOutMessage, [
      { text: strings.common.cancel, style: 'cancel' },
      { text: strings.settings.signOut, style: 'destructive', onPress: () => void signOut() },
    ]);
  }

  return (
    <ScrollView
      style={{ backgroundColor: colors.bg }}
      contentContainerStyle={[
        styles.content,
        { paddingTop: spacing.sm, paddingBottom: insets.bottom + spacing.xxl * 2 },
      ]}
    >
      <View style={styles.identity}>
        <Pressable
          onPress={changePhoto}
          disabled={photo.isPending}
          accessibilityRole="button"
          accessibilityLabel={strings.settings.changePhoto}
          style={({ pressed }) => ({ opacity: photo.isPending ? 0.5 : pressed ? 0.7 : 1 })}
        >
          <Avatar name={profile.display_name} size={72} uri={profile.avatar_url} />
          <View
            style={[styles.camera, { backgroundColor: colors.accent, borderColor: colors.bg }]}
            accessible={false}
          >
            <Icon name="camera.fill" size={12} color={colors.onAccent} />
          </View>
        </Pressable>
        <View style={styles.identityText}>
          <Text
            style={[typography.heading, { color: colors.text }]}
            accessibilityRole="header"
            numberOfLines={2}
          >
            {profile.display_name}
          </Text>
          <Pressable
            onPress={() => router.push('/libraries')}
            accessibilityRole="button"
            accessibilityLabel={strings.libraries.switchLabel(household.name)}
            style={({ pressed }) => [
              styles.library,
              {
                backgroundColor: colors.surface,
                borderColor: colors.line,
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <Text
              style={[typography.label, styles.libraryName, { color: colors.text }]}
              numberOfLines={1}
            >
              {household.name}
            </Text>
            <Icon name="chevron.down" size={11} color={colors.accent} />
          </Pressable>
        </View>
      </View>

      <Pressable
        onPress={() => router.push('/readings')}
        accessibilityRole="button"
        accessibilityLabel={
          totals
            ? strings.settings.statsLabel(readerName, totals.read, totals.thisYear, totals.toRead)
            : strings.readings.title
        }
        style={({ pressed }) => [
          styles.stats,
          { backgroundColor: colors.surface, borderColor: colors.line, opacity: pressed ? 0.7 : 1 },
        ]}
      >
        <Stat value={totals?.read} label={strings.settings.statRead(totals?.read ?? 0)} />
        <View style={[styles.rule, { backgroundColor: colors.line }]} />
        <Stat value={totals?.thisYear} label={strings.settings.statYear} />
        <View style={[styles.rule, { backgroundColor: colors.line }]} />
        <Stat value={totals?.toRead} label={strings.settings.statToRead} />
      </Pressable>

      <View style={styles.tiles}>
        <View style={styles.tileRow}>
          <Tile
            tone="accentWash"
            label={strings.loans.title}
            detail={
              loanLists
                ? strings.settings.loansTile(loanLists.lent.length, loanLists.borrowed.length)
                : ''
            }
            badge={
              loanLists && loanLists.toAnswer.length > 0
                ? strings.settings.toAnswer(loanLists.toAnswer.length)
                : null
            }
            onPress={() => router.push('/loans')}
          />
          <Tile
            tone="butter"
            label={strings.settings.listsTile}
            detail={listCount === undefined ? '' : strings.lists.profileValue(listCount)}
            onPress={() => router.push('/lists')}
          />
        </View>
        <View style={styles.tileRow}>
          <Tile
            tone="sky"
            label={strings.wishlist.title}
            detail={wishlist ? strings.wishlist.count(wishlist.items.length) : ''}
            onPress={() => router.push('/wishlist')}
          />
          <Tile
            tone="sage"
            label={strings.friends.title}
            detail={friends.data ? strings.friends.count(friends.data.length) : ''}
            badge={incoming > 0 ? strings.settings.friendRequests(incoming) : null}
            onPress={() => router.push('/friends')}
          />
        </View>
      </View>

      <RowGroup>
        {actableMembers.length > 1 ? (
          <DisclosureRow
            label={strings.settings.reader}
            value={activeMember.id === me.id ? strings.profiles.you : activeMember.display_name}
            onPress={() => router.push('/profiles')}
          />
        ) : null}
        <DisclosureRow
          label={strings.members.title}
          value={strings.libraries.members(members)}
          onPress={() => router.push('/settings/library')}
        />
        {isOwner ? (
          <DisclosureRow
            label={strings.settings.householdName}
            value={household.name}
            onPress={() =>
              router.push({
                pathname: '/edit-name',
                params: { kind: 'household', id: household.id, name: household.name },
              })
            }
          />
        ) : null}
        <DisclosureRow
          label={strings.settings.privacy}
          value={
            profile.library_visibility === 'private'
              ? strings.settings.privacyOff
              : strings.settings.privacyOn
          }
          onPress={() => router.push('/settings/privacy')}
        />
        <DisclosureRow
          label={strings.settings.displayName}
          value={profile.display_name}
          onPress={() =>
            router.push({
              pathname: '/edit-name',
              params: { kind: 'account', id: me.id, name: profile.display_name },
            })
          }
        />
      </RowGroup>

      <View style={styles.account}>
        {session?.user.email ? (
          <Text style={[typography.meta, { color: colors.textFaint }]}>{session.user.email}</Text>
        ) : null}
        <Button label={strings.settings.signOut} variant="danger" onPress={confirmSignOut} />
      </View>
    </ScrollView>
  );
}

function Stat({ value, label }: { value: number | undefined; label: string }) {
  const colors = useColors();
  return (
    <View style={styles.stat}>
      <Text style={[typography.display, styles.statValue, { color: colors.text }]}>
        {value === undefined ? '–' : numberFormat.format(value)}
      </Text>
      <Text style={[typography.meta, { color: colors.textMuted }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

function Tile({
  tone,
  label,
  detail,
  badge,
  onPress,
}: {
  tone: keyof Pick<Palette, 'accentWash' | 'butter' | 'sky' | 'sage'>;
  label: string;
  detail: string;
  /** Something waiting for an answer ("1 demande"). */
  badge?: string | null;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={[label, detail, badge].filter(Boolean).join(', ')}
      style={({ pressed }) => [
        styles.tile,
        { backgroundColor: colors[tone], opacity: pressed ? 0.7 : 1 },
      ]}
    >
      {badge ? (
        <View style={[styles.tileBadge, { backgroundColor: colors.accent }]}>
          <Text style={[typography.label, styles.tileBadgeText, { color: colors.onAccent }]}>
            {badge}
          </Text>
        </View>
      ) : null}
      <Text style={[typography.heading, styles.tileLabel, { color: colors.text }]}>{label}</Text>
      <Text style={[typography.meta, { color: colors.text }]} numberOfLines={1}>
        {detail}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.xl,
    paddingHorizontal: spacing.xl,
  },
  identity: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
  },
  identityText: {
    flex: 1,
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  camera: {
    position: 'absolute',
    right: -4,
    bottom: -4,
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  library: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 32,
    maxWidth: '100%',
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  libraryName: {
    flexShrink: 1,
  },
  stats: {
    flexDirection: 'row',
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  stat: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: spacing.xs,
  },
  statValue: {
    fontSize: 28,
    lineHeight: 32,
  },
  rule: {
    width: 1,
  },
  tiles: {
    gap: spacing.md,
  },
  tileRow: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  tile: {
    flex: 1,
    minHeight: 104,
    justifyContent: 'flex-end',
    gap: 2,
    padding: spacing.lg,
    borderRadius: radius.lg,
  },
  tileLabel: {
    fontSize: 20,
    lineHeight: 24,
  },
  tileBadge: {
    position: 'absolute',
    top: spacing.md,
    right: spacing.md,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  tileBadgeText: {
    fontSize: 12,
    lineHeight: 16,
  },
  account: {
    alignItems: 'center',
    gap: spacing.xs,
  },
});
