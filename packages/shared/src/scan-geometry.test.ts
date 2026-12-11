import { describe, expect, it } from 'vitest';
import {
  MAX_TILES,
  TILE_MAX_SIDE,
  bboxIoU,
  computeTileGrid,
  normalizeModelBbox,
  tileBboxToPhoto,
  touchesInnerTileEdge,
} from './scan-geometry.ts';

describe('computeTileGrid', () => {
  it('keeps a small photo whole', () => {
    const grid = computeTileGrid(1200, 900);
    expect(grid.tiles).toEqual([]);
    expect(grid.scale).toBe(1);
  });

  it('tiles a 12 MP iPhone photo with overlapping tiles within the size limit', () => {
    const grid = computeTileGrid(4032, 3024);
    expect(grid.tiles.length).toBeGreaterThan(1);
    expect(grid.tiles.length).toBeLessThanOrEqual(MAX_TILES);
    for (const tile of grid.tiles) {
      expect(Math.max(tile.pixels.width, tile.pixels.height)).toBeLessThanOrEqual(TILE_MAX_SIDE);
    }
    // Neighbours overlap by roughly 15 %.
    const [first, second] = grid.tiles;
    const overlap = first!.pixels.left + first!.pixels.width - second!.pixels.left;
    expect(overlap / first!.pixels.width).toBeGreaterThan(0.1);
    expect(overlap / first!.pixels.width).toBeLessThan(0.2);
  });

  it('covers the whole photo', () => {
    const grid = computeTileGrid(4032, 3024);
    const right = Math.max(...grid.tiles.map((t) => t.pixels.left + t.pixels.width));
    const bottom = Math.max(...grid.tiles.map((t) => t.pixels.top + t.pixels.height));
    expect([right, bottom]).toEqual([grid.width, grid.height]);
    expect(grid.tiles[0]!.rect.x).toBe(0);
  });

  it('downscales a huge photo to respect the tile budget', () => {
    const grid = computeTileGrid(12000, 9000);
    expect(grid.tiles.length).toBeLessThanOrEqual(MAX_TILES);
    expect(grid.scale).toBeLessThan(1);
  });

  it('rejects an invalid size', () => {
    expect(() => computeTileGrid(0, 100)).toThrow();
  });
});

describe('bbox mapping', () => {
  it('maps a tile-relative box to the full photo', () => {
    const tile = { x: 0.5, y: 0.25, width: 0.5, height: 0.5 };
    expect(tileBboxToPhoto([0.2, 0.4, 0.1, 0.2], tile)).toEqual([0.6, 0.45, 0.05, 0.1]);
  });

  it('accepts pixel boxes and clamps out-of-range ones', () => {
    expect(normalizeModelBbox([100, 50, 200, 100], 1000, 500)).toEqual([
      0.1,
      0.1,
      expect.closeTo(0.2),
      expect.closeTo(0.2),
    ]);
    expect(normalizeModelBbox([0.9, 0.5, 0.3, 0.2], 1, 1)).toEqual([
      0.9,
      0.5,
      expect.closeTo(0.1),
      expect.closeTo(0.2),
    ]);
    expect(normalizeModelBbox(null, 1, 1)).toBeNull();
    expect(normalizeModelBbox([0.5, 0.5, 0, 0.1], 1, 1)).toBeNull();
  });

  it('computes IoU and inner tile edges', () => {
    expect(bboxIoU([0, 0, 0.5, 0.5], [0, 0, 0.5, 0.5])).toBe(1);
    expect(bboxIoU([0, 0, 0.1, 0.1], [0.5, 0.5, 0.1, 0.1])).toBe(0);
    const tile = { x: 0, y: 0, width: 0.6, height: 1 };
    // Touches the right edge of a left tile (an inner edge), not its left edge (the photo's).
    expect(touchesInnerTileEdge([0.95, 0.2, 0.05, 0.3], tile)).toBe(true);
    expect(touchesInnerTileEdge([0, 0.2, 0.05, 0.3], tile)).toBe(false);
  });
});
