import { execFile } from 'node:child_process';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { platform } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { OcrLine } from '@exlibris/shared';
import { z } from 'zod';

export { ocrForTile } from '@exlibris/shared';

/**
 * Apple's on-device text recognition (`ocr/apple-ocr.swift`, the Vision framework iOS uses), run
 * on the Mac to measure what the app would read without a model. The tool is compiled once with
 * `xcrun swiftc`; its lines are saved per photo, keyed by the photo's SHA-256.
 */

const run = promisify(execFile);
const SOURCE = fileURLToPath(new URL('../ocr/apple-ocr.swift', import.meta.url));

const OcrLinesSchema = z.array(
  z.object({
    text: z.string(),
    confidence: z.number(),
    box: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  }),
);

const SavedSchema = z.object({ photoSha256: z.string(), lines: OcrLinesSchema });

async function mtime(path: string): Promise<number | null> {
  try {
    return (await stat(path)).mtimeMs;
  } catch {
    return null;
  }
}

/** The compiled tool, rebuilt when the Swift source is newer. */
async function tool(cacheDir: string): Promise<string> {
  if (platform() !== 'darwin') throw new Error('--apple-ocr needs macOS (Apple Vision)');
  const binary = join(cacheDir, 'bin', 'apple-ocr');
  const [built, source] = await Promise.all([mtime(binary), mtime(SOURCE)]);
  if (built === null || (source !== null && source > built)) {
    await mkdir(join(cacheDir, 'bin'), { recursive: true });
    try {
      await run('xcrun', ['swiftc', '-O', SOURCE, '-o', binary]);
    } catch (error) {
      throw new Error(
        `cannot compile ${SOURCE} (Xcode command line tools needed): ${(error as Error).message}`,
      );
    }
  }
  return binary;
}

/** The text Apple Vision reads on a photo, in the upright photo's fractions. */
export async function appleOcr(
  photoPath: string,
  photo: string,
  photoSha256: string,
  cacheDir: string,
): Promise<OcrLine[]> {
  const saved = join(cacheDir, 'apple', `${photo}.json`);
  try {
    const entry = SavedSchema.parse(JSON.parse(await readFile(saved, 'utf8')));
    if (entry.photoSha256 === photoSha256) return entry.lines;
  } catch {
    // Not saved yet, or unreadable: recognise again.
  }
  const { stdout } = await run(await tool(cacheDir), [photoPath], { maxBuffer: 16 * 1024 * 1024 });
  const lines = OcrLinesSchema.parse(JSON.parse(stdout));
  await mkdir(join(cacheDir, 'apple'), { recursive: true });
  await writeFile(saved, JSON.stringify({ photoSha256, lines }));
  return lines;
}
