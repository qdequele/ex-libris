import { COVERS_BUCKET, coverUrl } from '@exlibris/shared';
import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { StyleSheet, Text, View } from 'react-native';

import { queryKeys } from '@/lib/query-client';
import { supabase } from '@/lib/supabase';
import { strings } from '@/strings';
import { hairline, radius, shadows, typography, useColors } from '@/theme';

export const COVER_WIDTH = 52;
const RATIO = 1.5; // 2:3, the usual book proportion

type Props = {
  title: string;
  /** Open Library cover id (catalogue hits). */
  coverId?: number | null;
  /** Full cover URL (copies keep a snapshot of it). */
  uri?: string | null;
  width?: number;
};

const SIGNED_URL_SECONDS = 60 * 60;

/** A cover snapshot is a URL, or a path in the private `covers` bucket (custom books). */
function storagePathOf(uri: string | null | undefined): string | null {
  if (!uri || /^[a-z][a-z0-9+.-]*:/i.test(uri)) return null;
  return uri;
}

/** A signed URL for a custom cover, cached a little less than it lasts. */
function useCoverUrl(path: string | null) {
  return useQuery({
    queryKey: queryKeys.coverUrl(path ?? ''),
    queryFn: async () => {
      const { data, error } = await supabase.storage
        .from(COVERS_BUCKET)
        .createSignedUrl(path ?? '', SIGNED_URL_SECONDS);
      if (error) throw error;
      return data.signedUrl;
    },
    enabled: path !== null,
    staleTime: (SIGNED_URL_SECONDS - 10 * 60) * 1000,
    gcTime: (SIGNED_URL_SECONDS - 5 * 60) * 1000,
    retry: false,
  });
}

export function BookCover({ title, coverId, uri, width = COVER_WIDTH }: Props) {
  const colors = useColors();
  const path = storagePathOf(uri);
  const signed = useCoverUrl(path);
  const source = path
    ? (signed.data ?? null)
    : (uri ?? coverUrl(coverId ?? null, width > 120 ? 'L' : 'M'));
  const frame = [
    styles.frame,
    { width, height: width * RATIO, backgroundColor: colors.inset, borderColor: colors.line },
  ];

  if (!source) {
    // No cover: a plain cloth binding stamped with the title's initial.
    return (
      <View style={[frame, styles.placeholder]} accessible={false}>
        <Text
          style={[
            typography.coverInitial,
            { color: colors.textFaint, fontSize: Math.max(18, width * 0.35) },
          ]}
          allowFontScaling={false}
        >
          {title.trim().charAt(0).toUpperCase()}
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.lift, { borderRadius: radius.sm }]}>
      <Image
        source={{ uri: source }}
        style={frame}
        contentFit="cover"
        transition={150}
        recyclingKey={path ?? source}
        accessibilityLabel={strings.book.coverLabel(title)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    borderRadius: radius.sm,
    borderWidth: hairline,
    overflow: 'hidden',
  },
  /** Soft shadow: real covers sit on the cream page like a book on a table. */
  lift: {
    ...shadows.cover,
  },
  placeholder: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
