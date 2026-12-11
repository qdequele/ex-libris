import { describe, expect, it } from 'vitest';
import { mergeDetections, toPhotoDetections, type DetectedBook } from './scan-merge.ts';

function detection(
  title: string | null,
  bbox: [number, number, number, number],
  extra: Partial<DetectedBook> = {},
): DetectedBook {
  return {
    title,
    author: null,
    confidence: 0.9,
    bbox,
    notes: null,
    partial: false,
    detections: 1,
    ...extra,
  };
}

describe('toPhotoDetections', () => {
  it('maps tile boxes to the photo and flags boxes cut by an inner edge', () => {
    const tile = { x: 0, y: 0, width: 0.6, height: 1 };
    const [inside, cut] = toPhotoDetections(
      [
        { title: 'A', author: null, confidence: 0.9, bbox: [0.1, 0.1, 0.1, 0.5], notes: null },
        { title: 'B', author: null, confidence: 0.9, bbox: [0.95, 0.1, 0.05, 0.5], notes: null },
      ],
      { tile, width: 1000, height: 1000 },
    );
    expect(inside!.bbox).toEqual([expect.closeTo(0.06), 0.1, expect.closeTo(0.06), 0.5]);
    expect(inside!.partial).toBe(false);
    expect(cut!.partial).toBe(true);
  });
});

describe('mergeDetections', () => {
  it('merges the same spine seen by two tiles and keeps the full reading', () => {
    const merged = mergeDetections([
      detection('Germ', [0.55, 0.1, 0.03, 0.4], { partial: true, confidence: 0.5 }),
      detection('Germinal', [0.55, 0.1, 0.04, 0.4], { author: 'Zola' }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      title: 'Germinal',
      author: 'Zola',
      detections: 2,
      partial: false,
    });
  });

  it('keeps neighbouring spines apart', () => {
    const merged = mergeDetections([
      detection('Germinal', [0.1, 0.1, 0.05, 0.4]),
      detection('Nana', [0.16, 0.1, 0.05, 0.4]),
    ]);
    expect(merged.map((d) => d.title)).toEqual(['Germinal', 'Nana']);
  });

  it('keeps two different books whose boxes overlap a little', () => {
    const merged = mergeDetections([
      detection('Germinal', [0.1, 0.1, 0.06, 0.4]),
      detection('Candide', [0.14, 0.1, 0.06, 0.4]),
    ]);
    expect(merged).toHaveLength(2);
  });

  it('drops an unreadable duplicate of a read spine and fills the author', () => {
    const merged = mergeDetections([
      detection(null, [0.3, 0.1, 0.05, 0.4], { author: 'Camus', confidence: 0.2 }),
      detection("L'Étranger", [0.3, 0.1, 0.05, 0.4]),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ title: "L'Étranger", author: 'Camus' });
  });

  it('sorts by shelf row then left to right', () => {
    const merged = mergeDetections([
      detection('C', [0.1, 0.6, 0.05, 0.3]),
      detection('B', [0.5, 0.1, 0.05, 0.3]),
      detection('A', [0.1, 0.1, 0.05, 0.3]),
    ]);
    expect(merged.map((d) => d.title)).toEqual(['A', 'B', 'C']);
  });
});

describe('mergeDetections across a horizontal tile edge', () => {
  it('joins the two pieces of a tall spine', () => {
    const merged = mergeDetections([
      detection('Germinal', [0.31, 0.05, 0.06, 0.32], { partial: true }),
      detection('Germinal', [0.31, 0.31, 0.06, 0.12], { partial: true }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.bbox).toEqual([0.31, 0.05, expect.closeTo(0.06), expect.closeTo(0.38)]);
  });

  it('keeps two volumes of a series apart', () => {
    const merged = mergeDetections([
      detection('Harry Potter T.1', [0.1, 0.1, 0.05, 0.4]),
      detection('Harry Potter T.2', [0.1, 0.1, 0.05, 0.4]),
    ]);
    expect(merged).toHaveLength(2);
  });
});
