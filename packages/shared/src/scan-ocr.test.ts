import { describe, expect, it } from 'vitest';
import { assessLegibility, OcrLinesSchema, type OcrLine } from './scan-ocr.ts';

const line = (text: string, box: OcrLine['box']): OcrLine => ({ text, confidence: 1, box });

describe('assessLegibility', () => {
  it('accepts titles of a normal size, vertical spines included', () => {
    // 4000 x 3000: a vertical line 0.02 wide is 80 px thick, 0.02 of the long side.
    const lines = [
      line('Germinal', [0.1, 0.2, 0.02, 0.5]),
      line('Émile Zola', [0.13, 0.2, 0.02, 0.3]),
      line('n° 12', [0.2, 0.9, 0.001, 0.001]),
    ];
    expect(assessLegibility(lines, 4000, 3000)).toEqual({
      verdict: 'ok',
      lines: 2,
      textSize: 0.02,
    });
  });

  it('asks to come closer when the text is small', () => {
    const lines = [
      line('Germinal', [0.1, 0.2, 0.004, 0.1]),
      line('Nana', [0.2, 0.2, 0.005, 0.1]),
      line('Au Bonheur des Dames', [0.3, 0.2, 0.02, 0.1]),
    ];
    expect(assessLegibility(lines, 4000, 3000).verdict).toBe('too_small');
  });

  it('says so when no word was read', () => {
    expect(assessLegibility([line('N°3', [0.1, 0.1, 0.1, 0.1])], 4000, 3000)).toEqual({
      verdict: 'no_text',
      lines: 0,
      textSize: 0,
    });
    expect(assessLegibility([], 4000, 3000).verdict).toBe('no_text');
  });
});

describe('OcrLinesSchema', () => {
  it('rejects boxes outside the photo and empty text', () => {
    expect(OcrLinesSchema.safeParse([line('Germinal', [0.1, 0.1, 0.1, 0.1])]).success).toBe(true);
    expect(OcrLinesSchema.safeParse([line('Germinal', [0.95, 0.1, 0.1, 0.1])]).success).toBe(false);
    expect(OcrLinesSchema.safeParse([line('', [0.1, 0.1, 0.1, 0.1])]).success).toBe(false);
  });
});
