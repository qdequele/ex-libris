import { describe, expect, it } from 'vitest';
import {
  CommitScanSessionResultSchema,
  PhotoSearchRequestSchema,
  ScanDecisionsSchema,
  VisionOutputSchema,
  photoSearchPath,
  scanPhotoPath,
  scanTilePath,
} from './scan.ts';
import { FIXTURE_SHELF } from './scan-fixture.ts';

const H = '11111111-1111-4111-8111-111111111111';
const S = '22222222-2222-4222-8222-222222222222';
const P = '33333333-3333-4333-8333-333333333333';

describe('scan contracts', () => {
  it('builds Storage paths', () => {
    expect(scanPhotoPath(H, S, P)).toBe(`${H}/${S}/${P}.jpg`);
    expect(scanTilePath(H, S, P, 2)).toBe(`${H}/${S}/${P}/tile-2.jpg`);
    expect(PhotoSearchRequestSchema.safeParse({ path: photoSearchPath(H, P) }).success).toBe(true);
    expect(PhotoSearchRequestSchema.safeParse({ path: `${H}/${S}/${P}.jpg` }).success).toBe(false);
  });

  it('accepts sloppy model output', () => {
    const output = VisionOutputSchema.parse({
      books: [
        { title: '  ', author: 'X', confidence: '0.8', bbox: [0, 0, 1, 1] },
        { title: 'Germinal', confidence: 7, bbox: 'nope' },
      ],
    });
    expect(output.books[0]).toMatchObject({ title: null, author: 'X', confidence: 0.8 });
    expect(output.books[1]).toMatchObject({
      title: 'Germinal',
      author: null,
      confidence: 1,
      bbox: null,
    });
    expect(VisionOutputSchema.safeParse({ items: [] }).success).toBe(false);
  });

  it('validates decisions', () => {
    const item = '44444444-4444-4444-8444-444444444444';
    expect(
      ScanDecisionsSchema.safeParse([
        { item_id: item, action: 'accepted' },
        { item_id: item, action: 'chose_candidate', work_id: 'OL1W' },
        { item_id: item, action: 'chose_candidate', work_id: 'BNFc9fa3d05037c9d7aW' },
        { item_id: item, action: 'saved_custom', title: 'Carnets', authors: ['H. V.'] },
        { item_id: item, action: 'skipped', location: 'Salon' },
      ]).success,
    ).toBe(true);
    expect(
      ScanDecisionsSchema.safeParse([{ item_id: item, action: 'chose_candidate' }]).success,
    ).toBe(false);
    expect(
      CommitScanSessionResultSchema.parse({
        sessionId: S,
        added: 1,
        custom: 0,
        skipped: 2,
        alreadyOwned: 0,
        unreadable: 1,
      }).added,
    ).toBe(1);
  });

  it('has a realistic fixture shelf', () => {
    expect(FIXTURE_SHELF.filter((b) => b.title === null)).toHaveLength(1);
    expect(
      FIXTURE_SHELF.filter((b) => b.expected.status === 'not_found').length,
    ).toBeGreaterThanOrEqual(2);
    expect(
      FIXTURE_SHELF.filter((b) => b.expected.status === 'matched').length,
    ).toBeGreaterThanOrEqual(10);
  });
});
