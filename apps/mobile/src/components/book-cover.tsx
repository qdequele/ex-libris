import {
  cachedCoverUrl,
  coverFillUrl,
  coverRef,
  COVERS_BUCKET,
  type CachedCoverSize,
} from '@exlibris/shared';
import { useQuery } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { GeneratedCover } from '@/components/generated-cover';

import { env } from '@/lib/env';
import { queryKeys } from '@/lib/query-client';
import { supabase } from '@/lib/supabase';
import { strings } from '@/strings';
import { hairline, radius, shadows, useColors } from '@/theme';

export const COVER_WIDTH = 52;
const RATIO = 1.5; // 2:3, the usual book proportion

type Props = {
  title: string;
  /** Printed on the generated cover when the book has none (the first one). */
  authors?: readonly string[] | null;
  /** Open Library cover id (catalogue hits). */
  coverId?: number | null;
  /** Full cover URL (copies keep a snapshot of it). */
  uri?: string | null;
  /** ISBN of the edition: its cover is looked for when there is no cover id. */
  isbn?: string | null;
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

/**
 * Where to look for a catalogue cover, in order: the cover cache (Storage, no function call once
 * cached), then the `cover` function, which fetches it, caches it and returns it. Another URL is
 * used as it is.
 */
function coverSources(
  coverId: number | null | undefined,
  uri: string | null | undefined,
  isbn: string | null | undefined,
  size: CachedCoverSize,
): string[] {
  const ref = coverRef({ coverId, uri, isbn });
  if (ref) {
    return [
      cachedCoverUrl(env.EXPO_PUBLIC_SUPABASE_URL, ref, size),
      coverFillUrl(env.EXPO_PUBLIC_SUPABASE_URL, ref, size),
    ];
  }
  return uri ? [uri] : [];
}

export function BookCover({ title, authors, coverId, uri, isbn, width = COVER_WIDTH }: Props) {
  const colors = useColors();
  const path = storagePathOf(uri);
  const signed = useCoverUrl(path);
  // The sources that failed to load: the next one is tried, then the generated cover.
  const [failed, setFailed] = useState<readonly string[]>([]);
  const candidates = path
    ? signed.data
      ? [signed.data]
      : []
    : coverSources(coverId, uri, isbn, width > 120 ? 'L' : 'M');
  const source = candidates.find((candidate) => !failed.includes(candidate)) ?? null;
  const height = width * RATIO;
  const frame = [
    styles.frame,
    { width, height, backgroundColor: colors.inset, borderColor: colors.line },
  ];

  if (path && signed.isPending) {
    // A photo of the cover is on its way: a plain binding meanwhile, not a generated cover.
    return <View style={frame} accessible={false} />;
  }

  if (!source) {
    return (
      <View style={[styles.lift, { backgroundColor: colors.inset }]} accessible={false}>
        <View style={frame}>
          <GeneratedCover title={title} author={authors?.[0]} width={width} height={height} />
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.lift, { backgroundColor: colors.inset }]}>
      <Image
        source={{ uri: source }}
        style={frame}
        contentFit="cover"
        transition={150}
        recyclingKey={path ?? source}
        onError={() => setFailed((previous) => [...previous, source])}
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
    // A solid fill lets iOS compute the shadow from the shape instead of the pixels.
    borderRadius: radius.sm,
  },
});
