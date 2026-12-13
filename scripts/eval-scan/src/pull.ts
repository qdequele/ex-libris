import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * `pnpm eval:scan --pull-scans`: copies every shelf scan of the remote project into
 * `eval/scans/<date>_<session>/` (ignored by git: the repository is public). Per photo:
 * `<photo>.jpg` (the photo the app uploaded) and `<photo>.scan.json` (what the phone read, what the
 * model read, what the matching proposed, what the user decided). The annotation, `<photo>.json`,
 * is written later (`--draft-annotations`, then corrected by hand).
 *
 * Goes through the Supabase CLI, already signed in on this machine: no key in this repository.
 * Photos already copied are not copied again.
 */

export interface ScanItemRecord {
  id: string;
  raw_title: string | null;
  raw_author: string | null;
  confidence: number | null;
  bbox: unknown;
  notes: string | null;
  unreadable: boolean;
  match_status: string;
  proposed_work_id: string | null;
  candidates: unknown;
  duplicate_of_item_id: string | null;
  existing_copy_id: string | null;
  resolution: string | null;
  /** The work of the copy the user added from this item, if any: the user's own answer. */
  added_work_id: string | null;
  added_title: string | null;
}

export interface ScanPhotoRecord {
  session_id: string;
  session_created_at: string;
  session_status: string;
  photo_id: string;
  storage_path: string;
  width: number | null;
  height: number | null;
  ocr_lines: unknown;
  model: string | null;
  items: ScanItemRecord[];
}

const PHOTOS_SQL = `
select s.id as session_id, s.created_at::text as session_created_at, s.status as session_status,
  p.id as photo_id, p.storage_path, p.width, p.height, p.ocr_lines,
  (select r.model from public.scan_photo_runs r where r.photo_id = p.id order by r.started_at desc limit 1) as model,
  coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'raw_title', i.raw_title, 'raw_author', i.raw_author, 'confidence', i.confidence,
      'bbox', i.bbox, 'notes', i.notes, 'unreadable', i.unreadable, 'match_status', i.match_status,
      'proposed_work_id', i.proposed_work_id, 'candidates', i.candidates,
      'duplicate_of_item_id', i.duplicate_of_item_id, 'existing_copy_id', i.existing_copy_id,
      'resolution', i.resolution, 'added_work_id', c.ol_work_id, 'added_title', c.title_snapshot
    ) order by i.created_at, i.id)
    from public.scan_items i left join public.copies c on c.id = i.copy_id
    where i.photo_id = p.id
  ), '[]'::jsonb) as items
from public.scan_photos p join public.scan_sessions s on s.id = p.session_id
where p.status = 'done'
order by s.created_at, p.created_at`;

function supabase(args: string[], projectRef: string): string {
  return execFileSync('supabase', [...args, `--remote=${projectRef}`, '--yes'], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** The rows of `supabase db query -o json` (its JSON follows the CLI's own messages). */
export function parseQueryOutput(output: string): unknown[] {
  const start = output.indexOf('{');
  if (start < 0) throw new Error('supabase db query: no JSON in the output');
  const [value] = jsonPrefix(output.slice(start));
  const rows = (value as { rows?: unknown[] }).rows;
  if (!Array.isArray(rows)) throw new Error('supabase db query: no rows');
  return rows;
}

/** The first JSON value of a string, ignoring what follows it. */
function jsonPrefix(text: string): [unknown, number] {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (char === '\\') i++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === '{' || char === '[') depth++;
    else if (char === '}' || char === ']') {
      depth--;
      if (depth === 0) return [JSON.parse(text.slice(0, i + 1)), i + 1];
    }
  }
  throw new Error('supabase db query: truncated JSON');
}

/** `<date>_<first 8 characters of the session id>`. */
export function sessionFolder(record: Pick<ScanPhotoRecord, 'session_id' | 'session_created_at'>) {
  return `${record.session_created_at.slice(0, 10)}_${record.session_id.slice(0, 8)}`;
}

export async function pullScans(options: {
  dir: string;
  projectRef: string;
  log?: (line: string) => void;
}): Promise<{ photos: number; downloaded: number }> {
  const log = options.log ?? console.log;
  const rows = parseQueryOutput(
    supabase(['db', 'query', '-o', 'json', PHOTOS_SQL], options.projectRef),
  ) as ScanPhotoRecord[];
  let downloaded = 0;
  for (const row of rows) {
    const folder = join(options.dir, sessionFolder(row));
    await mkdir(folder, { recursive: true });
    const name = row.photo_id.slice(0, 8);
    await writeFile(join(folder, `${name}.scan.json`), `${JSON.stringify(row, null, 2)}\n`);
    const image = join(folder, `${name}.jpg`);
    if (!existsSync(image)) {
      supabase(
        ['storage', 'cp', `ss:///scans/${row.storage_path}`, image, '--experimental'],
        options.projectRef,
      );
      downloaded++;
    }
  }
  const sessions = new Set(rows.map((row) => row.session_id)).size;
  log(`${rows.length} photo(s) of ${sessions} scan(s) in ${options.dir}, ${downloaded} downloaded`);
  return { photos: rows.length, downloaded };
}
