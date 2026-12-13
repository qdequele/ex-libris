import {
  BOOKS_DISTINCT,
  BOOKS_INDEX,
  MATCH_SEARCH_LIMIT,
  REFRESH_BATCH_SIZE,
  REFRESH_EDITIONS_LIMIT,
  REFRESH_INTERVAL_DAYS,
  buildMatchQueries,
  decideCustomBook,
  normalizeIsbn,
  pickCover,
  type BookDoc,
  type CoverEdition,
  type RefreshCopy,
  type RefreshReport,
  type SuggestionHit,
} from '@exlibris/shared';
import { unauthorized } from '../_shared/errors.ts';
import { json, type Handler } from '../_shared/http.ts';
import type { MeiliClient } from '../_shared/meili.ts';
import { sameSecret } from '../_shared/secret.ts';
import { rpc, type SupabaseConfig } from '../_shared/supabase.ts';

export interface RefreshCatalogueDeps {
  /** Needs `serviceRoleKey`: the job reads and writes every library's copies. */
  supabase: SupabaseConfig;
  /** Searches the catalogue: the tenant-token parent key (`search` on `exlibris_*`) is enough. */
  meili: MeiliClient;
  /** `SYNC_LIBRARY_SECRET`, sent by the daily job as `x-sync-secret`. */
  syncSecret: string;
  batchSize?: number;
  log?: (message: string) => void;
}

const SUGGESTION_FIELDS = [
  'id',
  'edition_id',
  'title',
  'subtitle',
  'authors',
  'isbns',
  'cover_id',
  'first_publish_year',
  'editions_count',
] as const;

/** The catalogue reads the job needs. */
export interface RefreshCatalogue {
  /** Editions of a work, in the index's order (French and covered editions first). */
  editions(workId: string): Promise<CoverEdition[]>;
  /** The edition holding this ISBN, if any. */
  byIsbn(isbn: string): Promise<BookDoc | null>;
  /** Title (+ author) search, one edition per work, with ranking scores. */
  titleHits(title: string, author: string | null): Promise<SuggestionHit[]>;
}

export function meiliRefreshCatalogue(meili: MeiliClient): RefreshCatalogue {
  return {
    async editions(workId) {
      const [result] = await meili.multiSearch<CoverEdition>([
        {
          indexUid: BOOKS_INDEX,
          q: '',
          filter: `id = ${JSON.stringify(workId)}`,
          limit: REFRESH_EDITIONS_LIMIT,
          attributesToRetrieve: ['edition_id', 'isbns', 'cover_id'],
        },
      ]);
      return result?.hits ?? [];
    },
    async byIsbn(isbn) {
      const [result] = await meili.multiSearch<BookDoc>([
        { indexUid: BOOKS_INDEX, q: '', filter: `isbns = ${JSON.stringify(isbn)}`, limit: 1 },
      ]);
      return result?.hits[0] ?? null;
    },
    async titleHits(title, author) {
      const results = await meili.multiSearch<SuggestionHit>(
        buildMatchQueries({ title, author }).map((q) => ({
          indexUid: BOOKS_INDEX,
          q,
          distinct: BOOKS_DISTINCT,
          limit: MATCH_SEARCH_LIMIT,
          showRankingScore: true,
          attributesToRetrieve: SUGGESTION_FIELDS,
        })),
      );
      return results.flatMap((result) => result.hits);
    },
  };
}

type Outcome = 'cover' | 'linked' | 'suggested' | 'none';

async function refreshCopy(
  copy: RefreshCopy,
  catalogue: RefreshCatalogue,
  supabase: SupabaseConfig,
): Promise<Outcome> {
  const isbn = copy.isbn ? normalizeIsbn(copy.isbn) : null;
  if (!copy.custom) {
    if (!copy.ol_work_id) return 'none';
    const cover = pickCover(await catalogue.editions(copy.ol_work_id), isbn);
    if (!cover) return 'none';
    const set = await rpc<boolean>(
      supabase,
      'catalogue_set_cover',
      { p_copy_id: copy.copy_id, p_cover_url: cover },
      'service_role',
    );
    return set ? 'cover' : 'none';
  }

  const isbnEdition = isbn ? await catalogue.byIsbn(isbn) : null;
  const author = copy.authors.find((name) => name.trim() !== '') ?? null;
  const hits = isbnEdition || !author ? [] : await catalogue.titleHits(copy.title, author);
  const decision = decideCustomBook({ ...copy, isbn }, isbnEdition, hits);
  if (decision.action === 'none') return 'none';
  const target = decision.target;
  const args = {
    p_copy_id: copy.copy_id,
    p_ol_work_id: target.olWorkId,
    p_ol_edition_id: target.olEditionId,
    p_isbn: target.isbn,
    p_title: target.title,
    p_authors: target.authors,
    p_cover_url: target.coverUrl,
  };
  if (decision.action === 'link') {
    const linked = await rpc<number>(supabase, 'catalogue_link_copy', args, 'service_role');
    return (linked ?? 0) > 0 ? 'linked' : 'none';
  }
  const waiting = await rpc<boolean>(supabase, 'catalogue_suggest', args, 'service_role');
  return waiting ? 'suggested' : 'none';
}

/**
 * Daily job (pg_cron → `private.request_catalogue_refresh`, `x-sync-secret`): checks the copies
 * due (`catalogue_refresh_claim`, each at most once a week) against the catalogue. A failure on
 * one copy is logged and counted; the copy is retried next week.
 */
export function createRefreshCatalogueHandler(deps: RefreshCatalogueDeps): Handler {
  const catalogue = meiliRefreshCatalogue(deps.meili);
  const log = deps.log ?? ((message: string) => console.warn(message));
  return async (request) => {
    const secret = request.headers.get('x-sync-secret');
    if (secret === null || !sameSecret(secret, deps.syncSecret)) {
      throw unauthorized('Missing or invalid secret');
    }
    const copies =
      (await rpc<RefreshCopy[]>(
        deps.supabase,
        'catalogue_refresh_claim',
        { p_limit: deps.batchSize ?? REFRESH_BATCH_SIZE, p_days: REFRESH_INTERVAL_DAYS },
        'service_role',
      )) ?? [];
    const report: RefreshReport = { checked: 0, covers: 0, linked: 0, suggested: 0, failed: 0 };
    for (const copy of copies) {
      report.checked++;
      try {
        const outcome = await refreshCopy(copy, catalogue, deps.supabase);
        if (outcome === 'cover') report.covers++;
        else if (outcome === 'linked') report.linked++;
        else if (outcome === 'suggested') report.suggested++;
      } catch (error) {
        report.failed++;
        log(
          `refresh-catalogue: copy ${copy.copy_id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return json(report);
  };
}
