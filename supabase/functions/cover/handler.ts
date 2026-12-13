import {
  CATALOGUE_COVERS_BUCKET,
  cachedCoverPath,
  parseCoverFillPath,
  type CachedCoverSize,
  type CoverRef,
} from '@exlibris/shared';
import { HttpError } from '../_shared/errors.ts';
import { restSelect, uploadObject, type SupabaseConfig } from '../_shared/supabase.ts';

/** A cover no source had is asked for again after this long. */
export const MISS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Smaller is a placeholder (Open Library's 1×1 pixel), larger is not a cover. */
export const MIN_COVER_BYTES = 1000;
export const MAX_COVER_BYTES = 2 * 1024 * 1024;
const SOURCE_TIMEOUT_MS = 8000;
/** Cached covers never change: browsers and the app keep them a year. */
const IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const MISS_CACHE_CONTROL = 'public, max-age=86400';

export const COVER_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
} as const;

export interface CoverSource {
  name: string;
  /** The URL to try for this cover, or null when the source cannot serve this kind. */
  url(ref: CoverRef, size: CachedCoverSize): string | null;
}

/**
 * Where covers come from, in order. Open Library only for now: free to reuse. Google Books and
 * Amazon forbid storing their images; the BnF's cover service waits for a rights check.
 */
export const COVER_SOURCES: readonly CoverSource[] = [
  {
    name: 'openlibrary',
    url: (ref, size) =>
      `https://covers.openlibrary.org/b/${ref.kind}/${ref.value}-${size}.jpg?default=false`,
  },
];

export interface CoverDeps {
  /** Service role: reads and writes misses, uploads to the bucket. */
  supabase: SupabaseConfig;
  /** Fetch for the sources (defaults to `supabase.fetch`). */
  sourceFetch?: typeof fetch;
  sources?: readonly CoverSource[];
  now?: () => Date;
}

type Found = { kind: 'found'; bytes: Uint8Array<ArrayBuffer>; contentType: string; source: string };
type Lookup = Found | { kind: 'missing' } | { kind: 'unavailable' };

async function fromSource(
  fetchFn: typeof fetch,
  source: CoverSource,
  ref: CoverRef,
  size: CachedCoverSize,
): Promise<Lookup> {
  const url = source.url(ref, size);
  if (!url) return { kind: 'missing' };
  let response: Response;
  try {
    response = await fetchFn(url, {
      headers: { 'User-Agent': 'exlibris-cover-cache/1.0' },
      signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
    });
  } catch {
    return { kind: 'unavailable' };
  }
  if (response.status === 404) {
    await response.body?.cancel();
    return { kind: 'missing' };
  }
  if (!response.ok) {
    await response.body?.cancel();
    return { kind: 'unavailable' };
  }
  const contentType = (response.headers.get('Content-Type') ?? '').split(';')[0]?.trim() ?? '';
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!contentType.startsWith('image/') || bytes.length < MIN_COVER_BYTES)
    return { kind: 'missing' };
  if (bytes.length > MAX_COVER_BYTES) return { kind: 'missing' };
  return { kind: 'found', bytes, contentType, source: source.name };
}

/** First source with the cover; `unavailable` if none had it and one could not answer. */
export async function lookUpCover(
  fetchFn: typeof fetch,
  sources: readonly CoverSource[],
  ref: CoverRef,
  size: CachedCoverSize,
): Promise<Lookup> {
  let unavailable = false;
  for (const source of sources) {
    const result = await fromSource(fetchFn, source, ref, size);
    if (result.kind === 'found') return result;
    if (result.kind === 'unavailable') unavailable = true;
  }
  return unavailable ? { kind: 'unavailable' } : { kind: 'missing' };
}

function notFound(): Response {
  return new Response(null, {
    status: 404,
    headers: { ...COVER_CORS_HEADERS, 'Cache-Control': MISS_CACHE_CONTROL },
  });
}

async function recordMiss(config: SupabaseConfig, path: string, now: Date): Promise<void> {
  if (!config.serviceRoleKey) return;
  const key = config.serviceRoleKey;
  const headers: Record<string, string> = key.startsWith('sb_')
    ? { apikey: key }
    : { apikey: key, Authorization: `Bearer ${key}` };
  try {
    const response = await config.fetch(`${config.url}/rest/v1/cover_misses?on_conflict=path`, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify({ path, checked_at: now.toISOString() }),
      signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
    });
    if (!response.ok) console.error(`cover miss not recorded (${response.status})`);
    await response.body?.cancel();
  } catch {
    console.error('cover miss not recorded (network)');
  }
}

/**
 * GET /functions/v1/cover/{id|isbn}/{value}/{M|L}: the cover from the cache's sources. Found, it
 * is stored in `catalogue-covers` (so the app reads it from Storage next time) and returned;
 * found nowhere, the miss is remembered for 30 days and the answer is 404 (the app then draws
 * its generated cover). A source that fails is not a miss: nothing is remembered.
 */
export function createCoverHandler(deps: CoverDeps) {
  const sources = deps.sources ?? COVER_SOURCES;
  const sourceFetch = deps.sourceFetch ?? deps.supabase.fetch;
  const now = deps.now ?? (() => new Date());
  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') return new Response('ok', { headers: COVER_CORS_HEADERS });
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return new Response(null, { status: 405, headers: COVER_CORS_HEADERS });
    const parsed = parseCoverFillPath(new URL(request.url).pathname);
    if (!parsed) return new Response(null, { status: 400, headers: COVER_CORS_HEADERS });
    const path = cachedCoverPath(parsed.ref, parsed.size);
    const at = now();

    try {
      const misses = await restSelect<{ checked_at: string }>(
        deps.supabase,
        `cover_misses?path=eq.${encodeURIComponent(path)}&select=checked_at`,
        'service_role',
      );
      const checked = misses[0] ? Date.parse(misses[0].checked_at) : NaN;
      if (at.getTime() - checked < MISS_TTL_MS) return notFound();
    } catch (error) {
      // Without the miss table the function still serves covers; it only asks sources again.
      if (!(error instanceof HttpError)) throw error;
    }

    const result = await lookUpCover(sourceFetch, sources, parsed.ref, parsed.size);
    if (result.kind === 'unavailable')
      return new Response(null, { status: 502, headers: COVER_CORS_HEADERS });
    if (result.kind === 'missing') {
      await recordMiss(deps.supabase, path, at);
      return notFound();
    }
    const stored = await uploadObject(
      deps.supabase,
      CATALOGUE_COVERS_BUCKET,
      path,
      result.bytes,
      result.contentType,
      'service_role',
    );
    if (!stored) console.error(`cover ${path} from ${result.source} served but not stored`);
    return new Response(request.method === 'HEAD' ? null : result.bytes, {
      status: 200,
      headers: {
        ...COVER_CORS_HEADERS,
        'Content-Type': result.contentType,
        'Cache-Control': IMAGE_CACHE_CONTROL,
        'X-Cover-Source': result.source,
      },
    });
  };
}
