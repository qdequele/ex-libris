/**
 * Generated covers for books without one: a cloth-binding look made of a palette, a pattern and a
 * layout, all picked from a hash of the title and the author. The same book always gets the same
 * cover; two books rarely share one (13 patterns × 16 palettes × 3 layouts, plus per-book
 * variations in angle, density and position).
 *
 * Everything is drawn in a 100 × 150 box (2:3) and scaled by the component. The text never sits on
 * the pattern: it sits on a solid area (the background, a band or a plate), whose text colour has
 * at least 4.5:1 contrast (checked in the tests).
 */

export const COVER_BOX = { width: 100, height: 150 } as const;

export type CoverPalette = {
  /** Cloth colour. */
  bg: string;
  /** Pattern colour, drawn on `bg`. */
  ink: string;
  /** Text on `bg`. */
  text: string;
  /** Label plate or band. */
  plate: string;
  /** Text on `plate`. */
  plateText: string;
};

/** Book-cloth colours around the brand (tomato, butter, sage, sky on cream). */
export const COVER_PALETTES: readonly CoverPalette[] = [
  { bg: '#C8441E', ink: '#DD6440', text: '#FFFFFF', plate: '#FBF6EC', plateText: '#1F1C19' },
  { bg: '#2F5D4A', ink: '#457A63', text: '#FBF6EC', plate: '#CFE3D6', plateText: '#1F3B2D' },
  { bg: '#22324F', ink: '#3A4F78', text: '#F7E2A1', plate: '#F7E2A1', plateText: '#22324F' },
  { bg: '#F7E2A1', ink: '#E8C764', text: '#1F1C19', plate: '#1F1C19', plateText: '#F7E2A1' },
  { bg: '#D9E2F7', ink: '#B3C3EC', text: '#1F2A44', plate: '#FFFFFF', plateText: '#1F2A44' },
  { bg: '#5B2E4A', ink: '#7A4466', text: '#FDE3D9', plate: '#FDE3D9', plateText: '#5B2E4A' },
  { bg: '#C98A2B', ink: '#DCA34A', text: '#1F1C19', plate: '#FBF6EC', plateText: '#1F1C19' },
  { bg: '#F3ECDD', ink: '#E4572E', text: '#1F1C19', plate: '#FFFFFF', plateText: '#1F1C19' },
  { bg: '#1F5F66', ink: '#2E7A82', text: '#FFFFFF', plate: '#FBF6EC', plateText: '#1F5F66' },
  { bg: '#1F1C19', ink: '#3D3731', text: '#FBF6EC', plate: '#E4572E', plateText: '#1F1C19' },
  { bg: '#FDE3D9', ink: '#F4A98E', text: '#9E3416', plate: '#FFFFFF', plateText: '#9E3416' },
  { bg: '#CFE3D6', ink: '#A3C9B1', text: '#1F3B2D', plate: '#2F5D4A', plateText: '#FBF6EC' },
  { bg: '#8C2F2B', ink: '#A6443F', text: '#FBF6EC', plate: '#F7E2A1', plateText: '#5E1F1C' },
  { bg: '#6B6B3A', ink: '#83834E', text: '#FBF6EC', plate: '#FBF6EC', plateText: '#4A4A27' },
  { bg: '#E3DDF2', ink: '#C7BCE6', text: '#3B2E5E', plate: '#3B2E5E', plateText: '#E3DDF2' },
  { bg: '#46505C', ink: '#5D6875', text: '#FFFFFF', plate: '#D9E2F7', plateText: '#2B323B' },
];

/**
 * Where the text goes. `plate`: a card in the middle, the pattern all around. `band`: a strip
 * across the cover. `top`: text on the plain upper part, the pattern below a rule.
 */
export type CoverLayout = 'plate' | 'band' | 'top';

export const COVER_PATTERNS = [
  'stripes',
  'dots',
  'rings',
  'waves',
  'checks',
  'arcs',
  'chevrons',
  'grid',
  'rays',
  'bauhaus',
  'frame',
  'bands',
  'scales',
] as const;
export type CoverPattern = (typeof COVER_PATTERNS)[number];

export type CoverShape = { d: string; fill?: string; stroke?: string; strokeWidth?: number };

/** Text area in box units, and how the text sits in it. */
export type CoverTextArea = {
  x: number;
  y: number;
  width: number;
  height: number;
  align: 'left' | 'center';
  justify: 'start' | 'center' | 'end';
  color: string;
};

export type CoverDesign = {
  pattern: CoverPattern;
  layout: CoverLayout;
  palette: CoverPalette;
  /** Drawn in order, over `palette.bg`. */
  shapes: CoverShape[];
  text: CoverTextArea;
};

/** FNV-1a, 32 bits. */
export function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Small deterministic generator for the per-book variations (mulberry32). */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const W = COVER_BOX.width;
const H = COVER_BOX.height;

const r1 = (n: number) => Math.round(n * 10) / 10;

function circle(cx: number, cy: number, r: number): string {
  return `M${r1(cx - r)} ${r1(cy)}a${r1(r)} ${r1(r)} 0 1 0 ${r1(2 * r)} 0a${r1(r)} ${r1(r)} 0 1 0 ${r1(-2 * r)} 0Z`;
}

function rect(x: number, y: number, width: number, height: number): string {
  return `M${r1(x)} ${r1(y)}h${r1(width)}v${r1(height)}h${r1(-width)}Z`;
}

type Random = () => number;
const pick = <T>(random: Random, values: readonly T[]): T =>
  values[Math.floor(random() * values.length)] as T;

/** One pattern, full bleed. `ink` and `bg` come from the palette. */
function patternShapes(pattern: CoverPattern, p: CoverPalette, random: Random): CoverShape[] {
  switch (pattern) {
    case 'stripes': {
      const step = pick(random, [8, 10, 14]);
      const angle = pick(random, [0, 45, -45, 90]);
      const parts: string[] = [];
      if (angle === 0) {
        for (let y = 0; y < H; y += step) parts.push(rect(0, y, W, step / 2));
      } else if (angle === 90) {
        for (let x = 0; x < W; x += step) parts.push(rect(x, 0, step / 2, H));
      } else {
        // Parallelograms across the whole box, wide enough to cover it at 45°.
        const dir = angle > 0 ? 1 : -1;
        for (let x = -H; x < W + H; x += step) {
          const top = x;
          const bottom = x + dir * H;
          parts.push(
            `M${r1(top)} 0L${r1(top + step / 2)} 0L${r1(bottom + step / 2)} ${H}L${r1(bottom)} ${H}Z`,
          );
        }
      }
      return [{ d: parts.join(''), fill: p.ink }];
    }
    case 'dots': {
      const step = pick(random, [9, 12, 16]);
      const radius = step * pick(random, [0.18, 0.26]);
      const stagger = random() < 0.5;
      const parts: string[] = [];
      for (let row = 0, y = step / 2; y < H + step; row++, y += step) {
        const shift = stagger && row % 2 === 1 ? step / 2 : 0;
        for (let x = step / 2 - shift; x < W + step; x += step) parts.push(circle(x, y, radius));
      }
      return [{ d: parts.join(''), fill: p.ink }];
    }
    case 'rings': {
      const cx = pick(random, [0, W, W / 2]);
      const cy = pick(random, [0, H, H * 0.75]);
      const step = pick(random, [7, 10]);
      const parts: string[] = [];
      for (let r = step; r < 190; r += step) parts.push(circle(cx, cy, r));
      return [{ d: parts.join(''), stroke: p.ink, strokeWidth: step * 0.4 }];
    }
    case 'waves': {
      const step = pick(random, [9, 12]);
      const amp = step * 0.3;
      const len = pick(random, [16, 24]);
      const parts: string[] = [];
      for (let y = step / 2; y < H + step; y += step) {
        let d = `M-${len} ${r1(y)}`;
        for (let x = -len; x < W + len; x += len) {
          d += `q${len / 4} ${r1(-amp)} ${len / 2} 0t${len / 2} 0`;
        }
        parts.push(d);
      }
      return [{ d: parts.join(''), stroke: p.ink, strokeWidth: step * 0.28 }];
    }
    case 'checks': {
      const step = pick(random, [10, 12.5, 16.7]);
      const parts: string[] = [];
      for (let row = 0; row * step < H; row++) {
        for (let col = row % 2; col * step < W; col += 2) {
          parts.push(rect(col * step, row * step, step, step));
        }
      }
      return [{ d: parts.join(''), fill: p.ink }];
    }
    case 'arcs': {
      // A rainbow rising from the bottom edge, mid-century style: centred or from a corner.
      const cx = pick(random, [W / 2, 0, W]);
      const step = pick(random, [7, 9]);
      const max = cx === W / 2 ? 62 : 80;
      const parts: string[] = [];
      for (let r = max; r > 3; r -= step) parts.push(circle(cx, H, r));
      return [{ d: parts.join(''), stroke: p.ink, strokeWidth: step * 0.45 }];
    }
    case 'chevrons': {
      const step = pick(random, [10, 14]);
      const tooth = pick(random, [10, 14]);
      const parts: string[] = [];
      for (let y = 0; y < H + step; y += step) {
        let d = `M0 ${r1(y)}`;
        for (let x = 0; x < W; x += tooth)
          d += `l${tooth / 2} ${r1(-step / 2)}l${tooth / 2} ${r1(step / 2)}`;
        parts.push(d);
      }
      return [{ d: parts.join(''), stroke: p.ink, strokeWidth: step * 0.3 }];
    }
    case 'grid': {
      const step = pick(random, [8, 10, 12.5]);
      const parts: string[] = [];
      for (let x = step; x < W; x += step) parts.push(`M${r1(x)} 0V${H}`);
      for (let y = step; y < H; y += step) parts.push(`M0 ${r1(y)}H${W}`);
      return [{ d: parts.join(''), stroke: p.ink, strokeWidth: pick(random, [0.8, 1.6]) }];
    }
    case 'rays': {
      const cx = pick(random, [W / 2, 0, W]);
      const cy = pick(random, [H, H * 1.05]);
      const count = pick(random, [12, 18, 24]);
      const parts: string[] = [];
      for (let i = 0; i < count; i++) {
        const a0 = (Math.PI * 2 * i) / count;
        const a1 = a0 + Math.PI / count;
        const R = 260;
        parts.push(
          `M${r1(cx)} ${r1(cy)}L${r1(cx + R * Math.cos(a0))} ${r1(cy + R * Math.sin(a0))}L${r1(cx + R * Math.cos(a1))} ${r1(cy + R * Math.sin(a1))}Z`,
        );
      }
      return [{ d: parts.join(''), fill: p.ink }];
    }
    case 'bauhaus': {
      // A few large shapes: a disc, a block and a half-disc, moved around per book.
      const flip = random() < 0.5;
      const discX = flip ? W * 0.3 : W * 0.7;
      const shapes: CoverShape[] = [
        { d: circle(discX, H * 0.78, W * pick(random, [0.26, 0.32])), fill: p.ink },
        {
          d: rect(flip ? W * 0.62 : 0, H * 0.55, W * 0.38, H * 0.45),
          fill: p.plate,
        },
        {
          d: `M${flip ? W * 0.62 : 0} ${H}a${W * 0.19} ${W * 0.19} 0 0 1 ${W * 0.38} 0Z`,
          fill: p.ink,
        },
      ];
      return shapes;
    }
    case 'frame': {
      // Classic cloth binding: a double rule and corner fleurons (small diamonds).
      const m = pick(random, [6, 8]);
      const corners = [
        [m + 4, m + 4],
        [W - m - 4, m + 4],
        [m + 4, H - m - 4],
        [W - m - 4, H - m - 4],
      ];
      return [
        { d: rect(m, m, W - 2 * m, H - 2 * m), stroke: p.ink, strokeWidth: 1.6 },
        { d: rect(m + 3, m + 3, W - 2 * m - 6, H - 2 * m - 6), stroke: p.ink, strokeWidth: 0.7 },
        {
          d: corners.map(([x = 0, y = 0]) => `M${x} ${y - 3}l3 3l-3 3l-3 -3Z`).join(''),
          fill: p.ink,
        },
      ];
    }
    case 'bands': {
      // Old library binding: bands across the spine side and a tooled edge.
      const y0 = pick(random, [10, 16]);
      const parts: string[] = [];
      for (const y of [y0, y0 + 6, H - y0 - 10, H - y0 - 4]) parts.push(rect(0, y, W, 3));
      return [
        { d: parts.join(''), fill: p.ink },
        { d: rect(0, 0, 9, H), fill: p.ink },
      ];
    }
    case 'scales': {
      const step = pick(random, [12, 16]);
      const parts: string[] = [];
      for (let row = 0, y = 0; y < H + step; row++, y += step / 2) {
        const shift = row % 2 === 1 ? step / 2 : 0;
        for (let x = -shift; x < W + step; x += step) {
          parts.push(`M${r1(x)} ${r1(y)}a${step / 2} ${step / 2} 0 0 0 ${step} 0`);
        }
      }
      return [{ d: parts.join(''), stroke: p.ink, strokeWidth: 1.4 }];
    }
  }
}

/** Patterns whose shape already reserves room for the text use a fixed layout. */
const FIXED_LAYOUT: Partial<Record<CoverPattern, CoverLayout>> = {
  frame: 'top',
  bands: 'top',
  bauhaus: 'top',
  arcs: 'top',
};

/** The solid area the text sits on (drawn over the pattern), and where the text goes. */
function textArea(
  layout: CoverLayout,
  pattern: CoverPattern,
  p: CoverPalette,
  random: Random,
): { surfaces: CoverShape[]; area: CoverTextArea } {
  switch (layout) {
    case 'plate':
      return {
        surfaces: [{ d: rect(12, 34, 76, 70), fill: p.plate }],
        area: {
          x: 12,
          y: 34,
          width: 76,
          height: 70,
          align: 'center',
          justify: 'center',
          color: p.plateText,
        },
      };
    case 'band': {
      const y = pick(random, [40, 52, 64]);
      return {
        surfaces: [{ d: rect(0, y, W, 54), fill: p.plate }],
        area: {
          x: 0,
          y,
          width: W,
          height: 54,
          align: random() < 0.5 ? 'center' : 'left',
          justify: 'center',
          color: p.plateText,
        },
      };
    }
    case 'top': {
      if (pattern === 'frame') {
        // Inside the double rule.
        return {
          surfaces: [],
          area: {
            x: 12,
            y: 12,
            width: W - 24,
            height: H - 24,
            align: 'center',
            justify: 'center',
            color: p.text,
          },
        };
      }
      if (pattern === 'bands') {
        // Between the bands, right of the spine strip.
        return {
          surfaces: [],
          area: {
            x: 9,
            y: 26,
            width: W - 9,
            height: H - 52,
            align: 'left',
            justify: 'start',
            color: p.text,
          },
        };
      }
      // A plain upper part over the pattern, closed by a rule.
      return {
        surfaces: [
          { d: rect(0, 0, W, 84), fill: p.bg },
          { d: rect(8, 84, W - 16, 1.2), fill: p.ink },
        ],
        area: {
          x: 0,
          y: 0,
          width: W,
          height: 82,
          align: random() < 0.6 ? 'left' : 'center',
          justify: 'start',
          color: p.text,
        },
      };
    }
  }
}

/** The cover of a book, the same for the same title and author. */
export function coverDesign(title: string, author?: string | null): CoverDesign {
  const key = `${title.trim().toLowerCase()}|${(author ?? '').trim().toLowerCase()}`;
  const hash = hashString(key);
  const random = randomFrom(hash);
  // Through the generator: FNV's low bits barely move between similar titles.
  const pattern = pick(random, COVER_PATTERNS);
  const palette = pick(random, COVER_PALETTES);
  const layout = FIXED_LAYOUT[pattern] ?? pick(random, ['plate', 'band', 'top'] as const);

  const { surfaces, area } = textArea(layout, pattern, palette, random);
  const shapes = [...patternShapes(pattern, palette, random), ...surfaces];
  return { pattern, layout, palette, shapes, text: area };
}
