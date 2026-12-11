import { Platform, StyleSheet, type TextStyle } from 'react-native';

/**
 * Design tokens. Sober "old library" direction: paper, ink and wood tones,
 * a book serif for titles, generous spacing, hairline rules.
 */

export type Palette = {
  /** Page background: warm off-white paper. */
  paper: string;
  /** Slightly darker paper for inset surfaces (search field, cover placeholder). */
  paperDeep: string;
  /** Primary text. */
  ink: string;
  /** Secondary text (authors, metadata). */
  inkMuted: string;
  /** Tertiary text (placeholders, hints). */
  inkFaint: string;
  /** Accent: polished walnut, for interactive elements. */
  wood: string;
  /** Hairline rules and borders. */
  rule: string;
  /** Error accent: oxblood, the colour of old leather bindings. */
  danger: string;
  /** Raised surfaces (cards, sheets): a lighter paper. */
  paperRaised: string;
  /** Text on a walnut background. */
  onWood: string;
  /** Faint walnut wash, for selected rows and chips. */
  woodWash: string;
};

export const palettes = {
  light: {
    paper: '#F6F1E7',
    paperDeep: '#ECE4D4',
    ink: '#2A2420',
    inkMuted: '#6B5F55',
    inkFaint: '#9C9085',
    wood: '#7A4B2A',
    rule: '#D9CEBB',
    danger: '#8C2F2B',
    paperRaised: '#FBF8F1',
    onWood: '#FBF8F1',
    woodWash: '#EADBC8',
  },
} satisfies Record<'light', Palette>;

/**
 * Light only for now. To add a dark palette: add `palettes.dark`, then pick it here
 * from `useColorScheme()` and set `userInterfaceStyle` to "automatic" in app.json.
 */
export function useColors(): Palette {
  return palettes.light;
}

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 40,
} as const;

export const radius = {
  sm: 2,
  md: 10,
  lg: 16,
  pill: 999,
} as const;

/** Minimum touch target (Apple HIG). */
export const MIN_TOUCH = 44;

/** Extra touch area for small icon buttons. */
export const hitSlop = { top: 10, bottom: 10, left: 10, right: 10 } as const;

export const hairline = StyleSheet.hairlineWidth;

/**
 * Iowan Old Style ships with iOS: a warm old-style book face with true italics and bold,
 * no font download needed. Android falls back to its system serif (Noto Serif).
 */
const serif = Platform.select({ ios: 'Iowan Old Style', default: 'serif' });

export const typography = {
  display: { fontFamily: serif, fontSize: 34, lineHeight: 40, fontWeight: '700' },
  kicker: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    letterSpacing: 1.5,
    textTransform: 'uppercase',
  },
  heading: { fontFamily: serif, fontSize: 24, lineHeight: 30, fontWeight: '700' },
  title: { fontFamily: serif, fontSize: 18, lineHeight: 23, fontWeight: '700' },
  label: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  button: { fontSize: 16, lineHeight: 21, fontWeight: '600' },
  subtitle: { fontFamily: serif, fontSize: 15, lineHeight: 20, fontStyle: 'italic' },
  body: { fontSize: 15, lineHeight: 21 },
  meta: { fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'] },
  message: { fontFamily: serif, fontSize: 17, lineHeight: 24, fontStyle: 'italic' },
  coverInitial: { fontFamily: serif, fontSize: 22, fontStyle: 'italic' },
  avatar: { fontFamily: serif, fontSize: 28, fontWeight: '700' },
} as const satisfies Record<string, TextStyle>;
