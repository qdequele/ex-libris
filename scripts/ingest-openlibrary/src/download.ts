import { createWriteStream, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ReadableStream } from 'node:stream/web';
import { formatBytes, formatDuration } from './format.ts';
import { DUMP_KINDS, dumpFileName, type DumpKind, type Paths } from './paths.ts';

export interface RemoteDump {
  kind: DumpKind;
  url: string;
  fileName: string;
  size: number;
}

/** `ol_dump_works_latest.txt.gz` redirects to the dated file on archive.org. */
export async function resolveDump(kind: DumpKind, date: string): Promise<RemoteDump> {
  const requested =
    date === 'latest'
      ? `https://openlibrary.org/data/ol_dump_${kind}_latest.txt.gz`
      : `https://archive.org/download/ol_dump_${date}/${dumpFileName(kind, date)}`;
  const response = await fetch(requested, { method: 'HEAD', redirect: 'follow' });
  if (!response.ok) throw new Error(`HEAD ${requested}: HTTP ${response.status}`);
  const fileName = path.basename(new URL(response.url).pathname);
  if (!/^ol_dump_\w+_[\d-]+\.txt\.gz$/.test(fileName)) {
    throw new Error(`Unexpected dump file name "${fileName}" (from ${response.url})`);
  }
  const size = Number(response.headers.get('content-length'));
  if (!Number.isFinite(size) || size <= 0) throw new Error(`No Content-Length for ${response.url}`);
  return { kind, url: response.url, fileName, size };
}

/** Downloads `url` into `file`, appending to a partial file with an HTTP Range request. */
export async function downloadWithResume(url: string, file: string, size: number): Promise<void> {
  const have = existsSync(file) ? statSync(file).size : 0;
  if (have === size) {
    console.log(`• ${path.basename(file)}: complete (${formatBytes(size)}), skipped`);
    return;
  }
  if (have > size)
    throw new Error(`${file} is larger than the remote file (${have} > ${size} bytes): remove it`);

  const response = await fetch(url, { headers: have > 0 ? { Range: `bytes=${have}-` } : {} });
  if (have > 0 && response.status !== 206) {
    throw new Error(
      `GET ${url}: expected 206 Partial Content to resume, got HTTP ${response.status}`,
    );
  }
  if (!response.ok || !response.body) throw new Error(`GET ${url}: HTTP ${response.status}`);
  console.log(
    `• ${path.basename(file)}: ${have > 0 ? `resuming at ${formatBytes(have)}` : 'downloading'} of ${formatBytes(size)}`,
  );

  let received = have;
  let lastLog = Date.now();
  const started = Date.now();
  const progress = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (Date.now() - lastLog > 10_000) {
        lastLog = Date.now();
        const rate = (received - have) / ((Date.now() - started) / 1000);
        console.log(
          `  ${formatBytes(received)} / ${formatBytes(size)} (${((100 * received) / size).toFixed(1)}%)` +
            ` — ${formatBytes(rate)}/s — ETA ${formatDuration((size - received) / rate)}`,
        );
      }
      callback(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
    progress,
    createWriteStream(file, { flags: have > 0 ? 'a' : 'w' }),
  );
  const final = statSync(file).size;
  if (final !== size)
    throw new Error(`${file}: got ${final} bytes, expected ${size}; run download again to resume`);
  console.log(`• ${path.basename(file)}: done in ${formatDuration((Date.now() - started) / 1000)}`);
}

export async function download(paths: Paths, date: string): Promise<void> {
  mkdirSync(paths.dumpsDir, { recursive: true });
  for (const kind of DUMP_KINDS) {
    const remote = await resolveDump(kind, date);
    // archive.org drops long transfers now and then: each retry resumes where the last stopped.
    for (let attempt = 1; ; attempt++) {
      try {
        await downloadWithResume(
          remote.url,
          path.join(paths.dumpsDir, remote.fileName),
          remote.size,
        );
        break;
      } catch (error) {
        if (attempt >= 5) throw error;
        console.warn(`  ${(error as Error).message}; retrying in ${attempt * 10}s`);
        await sleep(attempt * 10_000);
      }
    }
  }
}
