import type { OcrLine, VisionOutput } from '@exlibris/shared';

export type { OcrLine };

/** An image sent to the vision model. */
export interface VisionImageInput {
  bytes: Uint8Array;
  mimeType: 'image/jpeg' | 'image/png';
  /** Shelf tile or photo, or a photo-search picture: changes the wording of the prompt. */
  kind: 'shelf' | 'search';
  /** Identifies the image for the fixture provider and the logs (e.g. "tile-3"). */
  label?: string;
  /** For the fixture provider: the rect of this image in the full photo (null: whole photo). */
  tile?: { x: number; y: number; width: number; height: number } | null;
  /** The image is a whole shelf photo, not a tile of one (changes the prompt's wording). */
  wholePhoto?: boolean;
  /** Text an OCR engine read on this image, given to the model as a hint. */
  ocr?: readonly OcrLine[] | null;
}

export interface VisionUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface VisionResult {
  output: VisionOutput;
  /** Model that produced `output`. */
  model: string;
  /** Every model called, in order (the primary, then the fallback if it failed). */
  modelsTried: string[];
  fallbackUsed: boolean;
  /** Calls made, retries included. */
  calls: number;
  usage: VisionUsage;
  latencyMs: number;
}

export interface VisionProvider {
  readonly name: 'openai-compatible' | 'fixture';
  analyze(image: VisionImageInput): Promise<VisionResult>;
}

/** The vision model failed (after retry and fallback). The message is safe to store and show. */
export class VisionError extends Error {
  readonly modelsTried: string[];
  readonly calls: number;
  readonly usage: VisionUsage;

  constructor(
    message: string,
    details: { modelsTried: string[]; calls: number; usage: VisionUsage },
  ) {
    super(message);
    this.name = 'VisionError';
    this.modelsTried = details.modelsTried;
    this.calls = details.calls;
    this.usage = details.usage;
  }
}
