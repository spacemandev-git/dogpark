/**
 * Design tokens: flat, modern, pastel. The web app turns these into CSS custom properties and the
 * NativeScript app into its stylesheet, so both read the same values. Flat means no drop shadows and
 * no gradients: depth comes from tonal fills and 1px lines.
 */

import type { FlairColor } from './records.ts';

export interface Palette {
  /** Page background. */
  bg: string;
  /** Cards, sheets and inputs. */
  surface: string;
  /** Hover, selected rows, quiet wells. */
  surfaceAlt: string;
  /** Dividers and card outlines: decoration, too faint to be the only edge of a control. */
  line: string;
  /** The border of an input, checkbox or other control: at least 3:1 against every surface. */
  controlLine: string;
  ink: string;
  inkSoft: string;
  inkFaint: string;
  /** Brand pastel: fills, selected tabs, avatars. */
  primary: string;
  /** Brand strong: primary buttons and links. */
  primaryStrong: string;
  /** Text on `primaryStrong`. */
  onPrimary: string;
  /** Text on `primary`. */
  primaryInk: string;
  danger: string;
  dangerSoft: string;
  success: string;
  successSoft: string;
  warning: string;
  warningSoft: string;
  /** Focus ring. */
  focus: string;
  overlay: string;
}

export const LIGHT: Palette = {
  bg: '#FBF8F3',
  surface: '#FFFFFF',
  surfaceAlt: '#F4EFE8',
  line: '#E9E2D8',
  controlLine: '#8C8799',
  ink: '#2F2A3B',
  inkSoft: '#655F74',
  inkFaint: '#6F6B79',
  primary: '#BFE6D0',
  primaryStrong: '#287B57',
  onPrimary: '#FFFFFF',
  primaryInk: '#1C5A40',
  danger: '#B03D51',
  dangerSoft: '#FBDDE2',
  success: '#277754',
  successSoft: '#D5F0E1',
  warning: '#8F6509',
  warningSoft: '#FCEFC4',
  focus: '#8E6FD1',
  overlay: 'rgba(47, 42, 59, 0.45)',
};

export const DARK: Palette = {
  bg: '#1D1A26',
  surface: '#272332',
  surfaceAlt: '#312C3F',
  line: '#3D374C',
  controlLine: '#8A839B',
  ink: '#F2EEF8',
  inkSoft: '#BDB6CC',
  inkFaint: '#9993A8',
  primary: '#2E5A47',
  primaryStrong: '#8FD9B3',
  onPrimary: '#12281E',
  primaryInk: '#CFF1DF',
  danger: '#F28CA0',
  dangerSoft: '#4A2530',
  success: '#8FD9B3',
  successSoft: '#24443A',
  warning: '#F0CF76',
  warningSoft: '#4A3D1B',
  focus: '#C3ADF5',
  overlay: 'rgba(0, 0, 0, 0.6)',
};

/** Pastel accents, each a soft fill and an ink that reads on it. Used for flairs, tags and avatars. */
export const ACCENTS: Record<FlairColor, { light: { fill: string; ink: string }; dark: { fill: string; ink: string } }> = {
  green: { light: { fill: '#C8ECD8', ink: '#1C5A40' }, dark: { fill: '#2E5A47', ink: '#CFF1DF' } },
  lavender: { light: { fill: '#DDD0F7', ink: '#4B2E91' }, dark: { fill: '#45376B', ink: '#E1D6FA' } },
  peach: { light: { fill: '#FFD9C4', ink: '#8A3F17' }, dark: { fill: '#623A27', ink: '#FFDCCB' } },
  sky: { light: { fill: '#C9E5FA', ink: '#17507F' }, dark: { fill: '#274A66', ink: '#CFE8FB' } },
  butter: { light: { fill: '#FBECB3', ink: '#6E4F04' }, dark: { fill: '#574719', ink: '#FBEEC0' } },
  rose: { light: { fill: '#FAD0DC', ink: '#8C2548' }, dark: { fill: '#5E2B3D', ink: '#FBD5E0' } },
  mint: { light: { fill: '#CDEFE6', ink: '#145A4B' }, dark: { fill: '#264F47', ink: '#CFF1E8' } },
  slate: { light: { fill: '#E3E1EA', ink: '#3F3A50' }, dark: { fill: '#3D374C', ink: '#E4E0EE' } },
};

export const RADIUS = { sm: 8, md: 14, lg: 20, xl: 28, pill: 999 } as const;
export const SPACE = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 48 } as const;
export const FONT_SIZE = { xs: 12, sm: 14, md: 16, lg: 18, xl: 22, xxl: 28, display: 36 } as const;
export const FONT_WEIGHT = { regular: 400, medium: 500, semibold: 600, bold: 700 } as const;

/** Web font stack. The web app bundles Nunito; mobile falls back to the platform's rounded or default face. */
export const FONT_FAMILY = "'Nunito', ui-rounded, 'SF Pro Rounded', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

/** Picks a stable accent for a DID or any other key, for avatars without a picture. */
export function accentFor(key: string): FlairColor {
  const colors = Object.keys(ACCENTS) as FlairColor[];
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return colors[hash % colors.length]!;
}
