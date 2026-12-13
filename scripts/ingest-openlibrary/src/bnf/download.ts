import { createWriteStream, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { formatBytes, formatDuration } from '../format.ts';
import type { Paths } from '../paths.ts';

/**
 * Public share of the data.bnf.fr dumps (linked from https://api.bnf.fr/fr/dumps-de-databnffr,
 * Licence Ouverte). It is a file-sharing web page, not a file server: a download is a form post
 * in a session, answered by a redirect to the file.
 */
export const BNF_SHARE_URL = 'https://pef.bnf.fr/link/539d6d59-c2e3-4e17-b24c-d8a83ca11944';

/** N-Triples archives: one triple per line, which the build filters with `grep`. */
export const BNF_DUMPS = {
  editions: 'databnf_editions_nt.tar.gz',
  contributions: 'databnf_contributions_nt.tar.gz',
  /** Authors with a page on data.bnf.fr. */
  persons: 'databnf_person_authors_nt.tar.gz',
  /** The other persons, two thirds of the authors: a name and little else. */
  elementary_persons: 'databnf_elementary_person_authors_nt.tar.gz',
  organizations: 'databnf_org_authors_nt.tar.gz',
} as const;
export type BnfDumpKind = keyof typeof BNF_DUMPS;

export interface SharePage {
  /** JSF view state, sent back with the form. */
  viewState: string;
  /** File name → id of its link in the file table (`fileTable:18:j_id_2f`). */
  links: Map<string, string>;
}

export function parseSharePage(html: string): SharePage {
  const viewState = /name="javax\.faces\.ViewState"[^>]*value="([^"]+)"/.exec(html)?.[1];
  if (!viewState)
    throw new Error('BnF share page: no javax.faces.ViewState (page layout changed?)');
  const links = new Map<string, string>();
  for (const match of html.matchAll(/<a id="(fileTable:\d+:[^"]+)"[^>]*>([^<]+)<\/a>/g)) {
    if (match[1] && match[2]) links.set(match[2].trim(), match[1]);
  }
  return { viewState, links };
}

/** Cookies of a session, kept across the three requests of a download. */
class CookieJar {
  private readonly cookies = new Map<string, string>();

  store(response: Response): void {
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const eq = pair?.indexOf('=') ?? -1;
      if (pair && eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }
}

const USER_AGENT = 'Mozilla/5.0 (ingest script)';

/** Opens the file's download stream: page, form post, then the redirect it answers with. */
async function openDownload(fileName: string): Promise<Response> {
  const jar = new CookieJar();
  const page = await fetch(BNF_SHARE_URL, { headers: { 'User-Agent': USER_AGENT } });
  if (!page.ok) throw new Error(`GET ${BNF_SHARE_URL}: HTTP ${page.status}`);
  jar.store(page);
  const { viewState, links } = parseSharePage(await page.text());
  const link = links.get(fileName);
  if (!link) throw new Error(`"${fileName}" is not listed on ${BNF_SHARE_URL}`);

  const form = new URLSearchParams({
    fileTable_selection: '',
    fileList_SUBMIT: '1',
    'javax.faces.ViewState': viewState,
    [link]: link,
  });
  const action = new URL('/webclient/godrive/PublicGoDrive.xhtml', BNF_SHARE_URL);
  const posted = await fetch(action, {
    method: 'POST',
    body: form,
    redirect: 'manual',
    headers: { 'User-Agent': USER_AGENT, Cookie: jar.header() },
  });
  jar.store(posted);
  const location = posted.headers.get('location');
  if (posted.status !== 302 || !location)
    throw new Error(
      `POST ${action.href}: expected a redirect to the file, got HTTP ${posted.status}`,
    );

  const file = await fetch(new URL(location, action), {
    headers: { 'User-Agent': USER_AGENT, Cookie: jar.header() },
  });
  if (!file.ok || !file.body) throw new Error(`GET ${location}: HTTP ${file.status}`);
  if (!/attachment/i.test(file.headers.get('content-disposition') ?? ''))
    throw new Error(`GET ${location}: not a file (the session was refused?)`);
  return file;
}

/** The share does not answer Range requests: an interrupted file starts again from zero. */
export async function downloadBnfFile(fileName: string, target: string): Promise<void> {
  const response = await openDownload(fileName);
  const size = Number(response.headers.get('content-length'));
  if (existsSync(target) && statSync(target).size === size) {
    await response.body?.cancel();
    console.log(`• ${fileName}: complete (${formatBytes(size)}), skipped`);
    return;
  }
  console.log(`• ${fileName}: downloading ${Number.isFinite(size) ? formatBytes(size) : ''}`);
  const started = Date.now();
  let received = 0;
  let lastLog = Date.now();
  const progress = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (Date.now() - lastLog > 10_000) {
        lastLog = Date.now();
        const rate = received / ((Date.now() - started) / 1000);
        console.log(
          `  ${formatBytes(received)} / ${formatBytes(size)} — ${formatBytes(rate)}/s — ETA ${formatDuration((size - received) / rate)}`,
        );
      }
      callback(null, chunk);
    },
  });
  const part = `${target}.part`;
  await pipeline(
    Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
    progress,
    createWriteStream(part),
  );
  if (Number.isFinite(size) && statSync(part).size !== size)
    throw new Error(`${part}: got ${statSync(part).size} bytes, expected ${size}; run again`);
  renameSync(part, target);
  console.log(`• ${fileName}: done in ${formatDuration((Date.now() - started) / 1000)}`);
}

export async function bnfDownload(paths: Paths): Promise<void> {
  mkdirSync(paths.bnfDir, { recursive: true });
  for (const fileName of Object.values(BNF_DUMPS)) {
    await downloadBnfFile(fileName, path.join(paths.bnfDir, fileName));
  }
}
