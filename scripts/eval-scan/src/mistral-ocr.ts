import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { OCR_MAX_LINES, OCR_MAX_TEXT_LENGTH, type OcrLine } from '@exlibris/shared';
import { z } from 'zod';
import { DEFAULT_VISION_BASE_URL } from '../../../supabase/functions/_shared/vision/openai-compatible.ts';

/**
 * Mistral's OCR through the AI Gateway (`POST /v1/ocr`), as a replacement for the text the phone
 * reads: same `OcrLine` shape, so the model gets it the same way. One line per text block Mistral
 * finds (often one spine), its lines joined; one per row of a table (often a row of spines). Saved per photo, keyed by the photo's SHA-256.
 */

export const MISTRAL_OCR_MODEL = 'mistral/mistral-ocr-4-1';

const BlockSchema = z.object({
  type: z.string(),
  content: z.string().nullable().optional(),
  top_left_x: z.number(),
  top_left_y: z.number(),
  bottom_right_x: z.number(),
  bottom_right_y: z.number(),
});

const ResponseSchema = z.object({
  pages: z
    .array(
      z.object({
        dimensions: z.object({ width: z.number(), height: z.number() }),
        blocks: z.array(BlockSchema).nullable().optional(),
      }),
    )
    .min(1),
});

export type MistralOcrResponse = z.infer<typeof ResponseSchema>;

const SavedSchema = z.object({ photoSha256: z.string(), model: z.string(), response: z.unknown() });

/** Mistral's text blocks as OCR lines, boxes in fractions of the photo. */
export function mistralLines(response: MistralOcrResponse): OcrLine[] {
  const page = response.pages[0]!;
  const { width, height } = page.dimensions;
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const lines: OcrLine[] = [];
  for (const block of page.blocks ?? []) {
    if (block.type === 'image') continue;
    // A table (Mistral often reads a row of spines as one) gives one line per row.
    const rows = (block.content ?? '')
      .split('\n')
      .map((row) =>
        row
          .replace(/\|/g, ' · ')
          .replace(/[\s·-]*$/, '')
          .replace(/^[\s·]*/, '')
          .trim(),
      )
      .filter((row) => row !== '' && !/^[-·\s:]+$/.test(row));
    const texts = block.type === 'table' ? rows : [rows.join(' · ')];
    const x = clamp(block.top_left_x / width);
    const y = clamp(block.top_left_y / height);
    const box: OcrLine['box'] = [
      x,
      y,
      clamp(block.bottom_right_x / width) - x,
      clamp(block.bottom_right_y / height) - y,
    ];
    for (const text of texts) {
      if (text)
        lines.push({
          text: text.replace(/\s+/g, ' ').slice(0, OCR_MAX_TEXT_LENGTH),
          confidence: 1,
          box,
        });
    }
  }
  return lines.slice(0, OCR_MAX_LINES);
}

export async function mistralOcr(options: {
  photoPath: string;
  photo: string;
  photoSha256: string;
  cacheDir: string;
  apiKey: string | undefined;
  model?: string;
  fetch?: typeof fetch;
}): Promise<OcrLine[]> {
  const model = options.model ?? MISTRAL_OCR_MODEL;
  const saved = join(options.cacheDir, 'mistral', `${options.photo}.json`);
  try {
    const entry = SavedSchema.parse(JSON.parse(await readFile(saved, 'utf8')));
    if (entry.photoSha256 === options.photoSha256 && entry.model === model) {
      return mistralLines(ResponseSchema.parse(entry.response));
    }
  } catch {
    // Not saved yet: ask Mistral.
  }
  if (!options.apiKey) throw new Error('--mistral-ocr needs GATEWAY_API_KEY (root .env.local)');
  const image = (await readFile(options.photoPath)).toString('base64');
  const response = await (options.fetch ?? fetch)(`${DEFAULT_VISION_BASE_URL}/ocr`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${options.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      document: { type: 'image_url', image_url: `data:image/jpeg;base64,${image}` },
    }),
  });
  if (!response.ok) {
    throw new Error(
      `Mistral OCR: HTTP ${response.status} ${(await response.text()).slice(0, 200)}`,
    );
  }
  const body = ResponseSchema.parse(await response.json());
  await mkdir(join(options.cacheDir, 'mistral'), { recursive: true });
  await writeFile(
    saved,
    JSON.stringify({ photoSha256: options.photoSha256, model, response: body }),
  );
  return mistralLines(body);
}
