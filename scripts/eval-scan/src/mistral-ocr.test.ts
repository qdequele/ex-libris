import { describe, expect, it } from 'vitest';
import { mistralLines } from './mistral-ocr.ts';

describe('mistralLines', () => {
  it('turns text blocks into lines in fractions of the photo', () => {
    const lines = mistralLines({
      pages: [
        {
          dimensions: { width: 1000, height: 2000 },
          blocks: [
            {
              type: 'text',
              content: 'Le Tripode\nEdgar\nHilsenrath',
              top_left_x: 100,
              top_left_y: 200,
              bottom_right_x: 150,
              bottom_right_y: 1200,
            },
            {
              type: 'table',
              content: '| Glénat | VAGABOND 27 |\n| --- | --- |\n| Glénat | VAGABOND 28 |',
              top_left_x: 0,
              top_left_y: 0,
              bottom_right_x: 1000,
              bottom_right_y: 100,
            },
            {
              type: 'image',
              content: null,
              top_left_x: 0,
              top_left_y: 0,
              bottom_right_x: 10,
              bottom_right_y: 10,
            },
          ],
        },
      ],
    });
    expect(lines).toHaveLength(3);
    expect(lines.slice(1).map((line) => line.text)).toEqual([
      'Glénat · VAGABOND 27',
      'Glénat · VAGABOND 28',
    ]);
    expect(lines[0]!.text).toBe('Le Tripode · Edgar · Hilsenrath');
    expect(lines[0]!.box[0]).toBeCloseTo(0.1);
    expect(lines[0]!.box[1]).toBeCloseTo(0.1);
    expect(lines[0]!.box[2]).toBeCloseTo(0.05);
    expect(lines[0]!.box[3]).toBeCloseTo(0.5);
  });
});
