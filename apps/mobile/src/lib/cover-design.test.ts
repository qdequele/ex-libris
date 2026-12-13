import { describe, expect, it } from 'vitest';

import { COVER_BOX, COVER_PALETTES, COVER_PATTERNS, coverDesign, hashString } from './cover-design';

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r = 0, g = 0, b = 0] = channels.map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const TITLES = Array.from({ length: 600 }, (_, i) => [`Livre ${i}`, `Auteur ${i % 37}`] as const);

describe('generated covers', () => {
  it('gives the same book the same cover, whatever the case and spacing', () => {
    expect(coverDesign('Le Petit Prince', 'Antoine de Saint-Exupéry')).toEqual(
      coverDesign('  le petit prince ', 'ANTOINE DE SAINT-EXUPÉRY'),
    );
    expect(coverDesign('1984')).toEqual(coverDesign('1984', null));
  });

  it('keeps the text readable on every palette', () => {
    for (const palette of COVER_PALETTES) {
      expect(contrast(palette.text, palette.bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.plateText, palette.plate)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('puts the text on its own solid area', () => {
    for (const [title, author] of TITLES) {
      const { text, palette, layout } = coverDesign(title, author);
      expect(text.color).toBe(layout === 'top' ? palette.text : palette.plateText);
      expect(text.x).toBeGreaterThanOrEqual(0);
      expect(text.y).toBeGreaterThanOrEqual(0);
      expect(text.x + text.width).toBeLessThanOrEqual(COVER_BOX.width);
      expect(text.y + text.height).toBeLessThanOrEqual(COVER_BOX.height);
      expect(text.height).toBeGreaterThanOrEqual(50);
    }
  });

  it('varies a lot from one book to the next', () => {
    const designs = TITLES.map(([title, author]) => coverDesign(title, author));
    expect(new Set(designs.map((d) => d.pattern)).size).toBe(COVER_PATTERNS.length);
    expect(new Set(designs.map((d) => d.palette.bg)).size).toBe(COVER_PALETTES.length);
    expect(new Set(designs.map((d) => d.layout)).size).toBe(3);
    const looks = new Set(designs.map((d) => JSON.stringify([d.palette.bg, d.shapes])));
    expect(looks.size).toBeGreaterThan(designs.length * 0.75);
    // Neighbouring books on a shelf rarely look alike.
    let same = 0;
    for (let i = 1; i < designs.length; i++) {
      const a = designs[i - 1]!;
      const b = designs[i]!;
      if (a.pattern === b.pattern && a.palette === b.palette) same++;
    }
    expect(same).toBeLessThan(designs.length * 0.05);
  });

  it('draws only well-formed paths', () => {
    for (const [title, author] of TITLES) {
      for (const shape of coverDesign(title, author).shapes) {
        expect(shape.d).not.toMatch(/NaN|undefined|Infinity/);
        expect(shape.fill ?? shape.stroke).toMatch(/^#[0-9A-F]{6}$/i);
      }
    }
  });

  it('hashes with FNV-1a', () => {
    expect(hashString('')).toBe(0x811c9dc5);
    expect(hashString('a')).toBe(0xe40c292c);
  });
});
