import {
  BricolageGrotesque_600SemiBold,
  BricolageGrotesque_700Bold,
} from '@expo-google-fonts/bricolage-grotesque';
import {
  DMSans_400Regular,
  DMSans_500Medium,
  DMSans_600SemiBold,
  DMSans_700Bold,
} from '@expo-google-fonts/dm-sans';
import { StyleSheet, type TextStyle, type ViewStyle } from 'react-native';

/**
 * Design tokens, brand direction "Bouquin, en plus doux": a calm cream interface where the fun
 * comes in small touches (stickers, Bouquin the mascot at key moments). Tomato is for actions;
 * butter, sage and sky are soft tints for highlights. Bricolage Grotesque for titles, DM Sans for
 * everything else. The brand canvas has the reasoning and the mock-ups.
 */

export type Palette = {
  /** Page background: cream. */
  bg: string;
  /** Raised surfaces: cards, fields, chips, sheets. */
  surface: string;
  /** Inset surfaces: pressed rows, cover placeholders, quiet wells. */
  inset: string;
  /** Primary text, and the outline of stickers and Bouquin. */
  text: string;
  /** Secondary text (authors, metadata, kickers). */
  textMuted: string;
  /** Tertiary text (placeholders, hints). Still 4.5:1 on cream. */
  textFaint: string;
  /** Tomato, deep enough to carry text on cream and white text on it. Actions, links, selection. */
  accent: string;
  /** Text and icons on an accent fill. */
  onAccent: string;
  /** Faint tomato tint, for selected rows and accent pills. */
  accentWash: string;
  /** Tomato text on accentWash. */
  accentDeep: string;
  /** Hairline rules and borders. */
  line: string;
  /** Errors and overdue loans. Darker than the accent so the two stay apart. */
  danger: string;
  /** Soft tints for pills and stickers. Text on them is `text`. */
  butter: string;
  sage: string;
  sky: string;
  /** Bouquin's bright tomato and cheeks: decoration only, never text. */
  bouquin: string;
  bouquinCheek: string;
};

export const palettes = {
  light: {
    bg: '#FBF6EC',
    surface: '#FFFFFF',
    inset: '#F3ECDD',
    text: '#1F1C19',
    textMuted: '#5F574B',
    textFaint: '#766B5B',
    accent: '#C8441E',
    onAccent: '#FFFFFF',
    accentWash: '#FDE3D9',
    accentDeep: '#9E3416',
    line: '#EADFCB',
    danger: '#A1281F',
    butter: '#F7E2A1',
    sage: '#CFE3D6',
    sky: '#D9E2F7',
    bouquin: '#E4572E',
    bouquinCheek: '#F29C7D',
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
  sm: 8,
  md: 16,
  lg: 22,
  pill: 999,
} as const;

/** Minimum touch target (Apple HIG). */
export const MIN_TOUCH = 44;

/** Extra touch area for small icon buttons. */
export const hitSlop = { top: 10, bottom: 10, left: 10, right: 10 } as const;

export const hairline = StyleSheet.hairlineWidth;

/** Soft, low shadows: things sit on the page, they never float. */
export const shadows = {
  card: {
    shadowColor: '#1F1C19',
    shadowOpacity: 0.06,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  cover: {
    shadowColor: '#1F1C19',
    shadowOpacity: 0.16,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 5 },
  },
} as const satisfies Record<string, ViewStyle>;

/** Font files loaded at start-up (see the root layout). Keys are the family names used below. */
export const fontAssets = {
  BricolageGrotesque_600SemiBold,
  BricolageGrotesque_700Bold,
  DMSans_400Regular,
  DMSans_500Medium,
  DMSans_600SemiBold,
  DMSans_700Bold,
};

/**
 * Each weight is its own family: with these fonts, iOS ignores `fontWeight`. To make text
 * bolder, switch the family (`fonts.bodyBold`), never set `fontWeight`.
 */
export const fonts = {
  display: 'BricolageGrotesque_700Bold',
  displaySemi: 'BricolageGrotesque_600SemiBold',
  body: 'DMSans_400Regular',
  bodyMedium: 'DMSans_500Medium',
  bodySemi: 'DMSans_600SemiBold',
  bodyBold: 'DMSans_700Bold',
} as const satisfies Record<string, keyof typeof fontAssets>;

export const typography = {
  display: { fontFamily: fonts.display, fontSize: 34, lineHeight: 38, letterSpacing: -0.8 },
  kicker: {
    fontFamily: fonts.bodyBold,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },
  heading: { fontFamily: fonts.display, fontSize: 24, lineHeight: 29, letterSpacing: -0.4 },
  title: { fontFamily: fonts.displaySemi, fontSize: 17, lineHeight: 22, letterSpacing: -0.2 },
  label: { fontFamily: fonts.bodySemi, fontSize: 13, lineHeight: 18 },
  button: { fontFamily: fonts.display, fontSize: 17, lineHeight: 22 },
  subtitle: { fontFamily: fonts.bodyMedium, fontSize: 15, lineHeight: 20 },
  body: { fontFamily: fonts.body, fontSize: 15, lineHeight: 21 },
  meta: { fontFamily: fonts.body, fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'] },
  message: { fontFamily: fonts.displaySemi, fontSize: 19, lineHeight: 25, letterSpacing: -0.2 },
  coverInitial: { fontFamily: fonts.display, fontSize: 22 },
  avatar: { fontFamily: fonts.display, fontSize: 28 },
} as const satisfies Record<string, TextStyle>;
