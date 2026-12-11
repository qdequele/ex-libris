import { OcrLinesSchema, type OcrLine } from '@exlibris/shared';
import { requireOptionalNativeModule } from 'expo';

/**
 * Apple's on-device text recognition (ios/TextRecognitionModule.swift). Absent in Expo Go and on
 * Android: `recognizeText` then returns null and the scan falls back to tiles, as before.
 */

export interface TextRecognition {
  /** Size of the upright photo the text was read on, in pixels. */
  width: number;
  height: number;
  lines: OcrLine[];
}

interface NativeModule {
  recognize(uri: string): Promise<{ width: number; height: number; lines: unknown }>;
}

const native = requireOptionalNativeModule<NativeModule>('TextRecognition');

export function isTextRecognitionAvailable(): boolean {
  return native !== null;
}

/** The text of a photo, or null when recognition is unavailable or failed. */
export async function recognizeText(uri: string): Promise<TextRecognition | null> {
  if (!native) return null;
  try {
    const result = await native.recognize(uri);
    // Lines the server would refuse (a box rounded outside the photo) are dropped one by one.
    const lines = Array.isArray(result.lines)
      ? result.lines.flatMap((line) => {
          const parsed = OcrLinesSchema.element.safeParse(line);
          return parsed.success ? [parsed.data] : [];
        })
      : [];
    return { width: result.width, height: result.height, lines };
  } catch (error) {
    console.warn('Text recognition failed', error);
    return null;
  }
}
