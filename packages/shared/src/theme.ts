/**
 * Design tokens of the social space: flat, plain and readable, in Dog Park's colours. The web app
 * turns these into CSS custom properties. Flat means no drop shadows and no gradients: depth comes
 * from tonal fills and 1px lines.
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
  /** Brand fill: selected tabs, avatars, highlights. */
  primary: string;
  /** Brand action colour: primary buttons and links. */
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

// Both palettes are Dog Park's colours (`src/lib/styles/tokens.css` in the webapp: the rift
// grounds for surfaces, core white for ink, cyan and cobalt for actions), toned for reading rather
// than display. Dark is the default, as the rest of the site is dark. Every text and control pair
// meets WCAG AA (checked by the web app's theme test).

export const LIGHT: Palette = {
  bg: '#FAF9FE',
  surface: '#FFFFFF',
  surfaceAlt: '#F0ECF8',
  line: '#E2DBF0',
  controlLine: '#7D7299',
  ink: '#110622',
  inkSoft: '#4A3D68',
  inkFaint: '#5F5480',
  primary: '#E3DCFF',
  primaryStrong: '#2A2BFF',
  onPrimary: '#FFFFFF',
  primaryInk: '#22107A',
  danger: '#C4102B',
  dangerSoft: '#FFE0E5',
  success: '#1C6B0C',
  successSoft: '#DDF7D4',
  warning: '#6E5A00',
  warningSoft: '#FFF6C2',
  focus: '#C8007A',
  overlay: 'rgba(17, 6, 34, 0.5)',
};

export const DARK: Palette = {
  bg: '#05020A',
  surface: '#110622',
  surfaceAlt: '#1C0B36',
  line: '#341763',
  controlLine: '#8C7BBF',
  ink: '#FAF9FE',
  inkSoft: '#B9A8DC',
  inkFaint: '#9F8ECB',
  primary: '#341763',
  primaryStrong: '#00F0FF',
  onPrimary: '#05020A',
  primaryInk: '#FAF9FE',
  danger: '#FF5C72',
  dangerSoft: '#3D0A1C',
  success: '#5CFF2E',
  successSoft: '#123A0A',
  warning: '#FFE600',
  warningSoft: '#3A3300',
  focus: '#00F0FF',
  overlay: 'rgba(5, 2, 10, 0.72)',
};

/**
 * Accents, each a fill and an ink that reads on it. Used for role flairs, tags and avatars. The
 * names are stored in flair records and never change; what each shows is Dog Park's: green is
 * the acid green, lavender the rift violet, sky the cyan, rose the magenta, butter the volt yellow,
 * peach the crimson, mint between cyan and green, slate the seam's grey-violet.
 */
export const ACCENTS: Record<FlairColor, { light: { fill: string; ink: string }; dark: { fill: string; ink: string } }> = {
  green: { light: { fill: '#DCF8D2', ink: '#1C5A0C' }, dark: { fill: '#1C3A12', ink: '#BEFFA6' } },
  lavender: { light: { fill: '#E7DEFF', ink: '#4B1FB0' }, dark: { fill: '#30196A', ink: '#DCCCFF' } },
  peach: { light: { fill: '#FFE1D6', ink: '#8C2A12' }, dark: { fill: '#4A1C12', ink: '#FFCDBC' } },
  sky: { light: { fill: '#D4F8FC', ink: '#0B5560' }, dark: { fill: '#0B3A42', ink: '#B5F8FF' } },
  butter: { light: { fill: '#FFF5BD', ink: '#665400' }, dark: { fill: '#3B3500', ink: '#FFF29E' } },
  rose: { light: { fill: '#FFDDF0', ink: '#970B5C' }, dark: { fill: '#4A0C35', ink: '#FFC4E6' } },
  mint: { light: { fill: '#D5FBEE', ink: '#0D5A45' }, dark: { fill: '#0D3A30', ink: '#B4FFE5' } },
  slate: { light: { fill: '#EAE7F2', ink: '#3B3452' }, dark: { fill: '#2A2340', ink: '#E2DCF2' } },
};

/** Corner radii. Small on purpose: the site around these screens is square-cornered. */
export const RADIUS = { sm: 2, md: 4, lg: 6, xl: 8, pill: 999 } as const;
export const SPACE = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 48 } as const;
export const FONT_SIZE = { xs: 12, sm: 14, md: 16, lg: 18, xl: 22, xxl: 28, display: 36 } as const;
export const FONT_WEIGHT = { regular: 400, medium: 500, semibold: 600, bold: 700 } as const;

/** Font stack. The site self-hosts Space Grotesk (`@fontsource-variable/space-grotesk`); the rest are fallbacks. */
export const FONT_FAMILY = "'Space Grotesk Variable', 'Space Grotesk', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

/** Picks a stable accent for a DID or any other key, for avatars without a picture. */
export function accentFor(key: string): FlairColor {
  const colors = Object.keys(ACCENTS) as FlairColor[];
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return colors[hash % colors.length]!;
}
