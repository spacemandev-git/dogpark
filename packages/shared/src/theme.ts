/**
 * Design tokens of a community's app: flat, modern and pastel, in the community's own color. The
 * web app turns these into CSS custom properties. Flat means no drop shadows and no gradients:
 * depth comes from tonal fills and 1px lines.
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
  /** Brand action color: primary buttons and links. */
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

// ----- Color arithmetic ------------------------------------------------------------------------

type Rgb = [number, number, number];

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

export function parseHex(hex: string): Rgb {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? [...clean].map((c) => c + c).join('') : clean;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as Rgb;
}

/** WCAG relative luminance. */
export function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

interface Hsl {
  h: number;
  s: number;
  l: number;
}

function toHsl(hex: string): Hsl {
  const [r, g, b] = parseHex(hex).map((v) => v / 255) as Rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s, l };
}

function toHex({ h, s, l }: Hsl): string {
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  s = clamp(s);
  l = clamp(l);
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return `#${[f(0), f(8), f(4)].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

/**
 * Moves a color's lightness, darker (`-1`) or lighter (`1`), until it reaches `ratio` against
 * every color in `against`. Black and white always get there against the surfaces it is asked
 * about, so this ends.
 */
function reach(color: Hsl, against: readonly string[], ratio: number, direction: -1 | 1): string {
  let l = color.l;
  for (;;) {
    const hex = toHex({ ...color, l });
    if (against.every((other) => contrastRatio(hex, other) >= ratio)) return hex;
    if (l <= 0 || l >= 1) return direction < 0 ? '#000000' : '#FFFFFF';
    l = Math.min(1, Math.max(0, l + direction * 0.01));
  }
}

// ----- Palettes ---------------------------------------------------------------------------------

/** Dog Park's own accent: the platform's site and a community that has not picked one. */
export const DEFAULT_ACCENT = '#5FAE86';

/**
 * A community's light or dark palette, derived from its one accent color. Neutrals take a faint
 * tint of the accent's hue; the pastel fill and the action color are the accent itself, moved in
 * lightness until every text and control pair meets WCAG AA (4.5:1 for text, 3:1 for control
 * edges and the focus ring). Any accent works, grey and neon ones included.
 */
export function paletteFor(accent: string, mode: 'light' | 'dark'): Palette {
  const { h, s, l } = toHsl(isHexColor(accent) ? accent : DEFAULT_ACCENT);
  // A grey accent stays grey; anything else becomes a pastel of the same hue.
  const ps = s < 0.08 ? s : Math.min(0.75, Math.max(0.4, s));
  const ns = Math.min(s, 0.35) * (mode === 'light' ? 0.45 : 0.5);
  const c = (sat: number, light: number): Hsl => ({ h, s: sat, l: light });

  if (mode === 'light') {
    const bg = toHex(c(ns, 0.975));
    const surface = '#FFFFFF';
    const surfaceAlt = toHex(c(ns * 1.6, 0.945));
    const surfaces = [bg, surface, surfaceAlt];
    const primary = toHex(c(ps, 0.87));
    const dangerSoft = '#FBDDE2';
    const successSoft = '#D5F0E1';
    const warningSoft = '#FCEFC4';
    const onPrimary = '#FFFFFF';
    return {
      bg,
      surface,
      surfaceAlt,
      line: toHex(c(ns * 1.6, 0.885)),
      controlLine: reach(c(ns, 0.56), surfaces, 3, -1),
      ink: reach(c(0.22, 0.16), [...surfaces, primary, dangerSoft, successSoft, warningSoft], 4.5, -1),
      inkSoft: reach(c(0.12, 0.37), surfaces, 4.5, -1),
      inkFaint: reach(c(0.1, 0.44), surfaces, 4.5, -1),
      primary,
      primaryStrong: reach(c(Math.max(s, 0.45), Math.min(l, 0.5)), [...surfaces, onPrimary], 4.5, -1),
      onPrimary,
      primaryInk: reach(c(ps, 0.28), [primary], 4.5, -1),
      danger: reach(toHsl('#B03D51'), [...surfaces, dangerSoft], 4.5, -1),
      dangerSoft,
      success: reach(toHsl('#277754'), [...surfaces, successSoft], 4.5, -1),
      successSoft,
      warning: reach(toHsl('#8F6509'), [...surfaces, warningSoft], 4.5, -1),
      warningSoft,
      focus: reach(c(ps, 0.45), surfaces, 3, -1),
      overlay: 'rgba(30, 28, 38, 0.45)',
    };
  }

  const bg = toHex(c(ns, 0.1));
  const surface = toHex(c(ns, 0.14));
  const surfaceAlt = toHex(c(ns, 0.185));
  const surfaces = [bg, surface, surfaceAlt];
  const primary = toHex(c(ps * 0.55, 0.27));
  const dangerSoft = '#4A2530';
  const successSoft = '#24443A';
  const warningSoft = '#4A3D1B';
  const primaryStrong = reach(c(ps, 0.74), surfaces, 4.5, 1);
  return {
    bg,
    surface,
    surfaceAlt,
    line: toHex(c(ns, 0.26)),
    controlLine: reach(c(ns, 0.5), surfaces, 3, 1),
    ink: reach(c(0.3, 0.95), [...surfaces, primary, dangerSoft, successSoft, warningSoft], 4.5, 1),
    inkSoft: reach(c(0.12, 0.77), surfaces, 4.5, 1),
    inkFaint: reach(c(0.1, 0.67), surfaces, 4.5, 1),
    primary,
    primaryStrong,
    onPrimary: reach(c(0.4, 0.12), [primaryStrong], 4.5, -1),
    primaryInk: reach(c(ps, 0.88), [primary], 4.5, 1),
    danger: reach(toHsl('#F28CA0'), [...surfaces, dangerSoft], 4.5, 1),
    dangerSoft,
    success: reach(toHsl('#8FD9B3'), [...surfaces, successSoft], 4.5, 1),
    successSoft,
    warning: reach(toHsl('#F0CF76'), [...surfaces, warningSoft], 4.5, 1),
    warningSoft,
    focus: reach(c(ps, 0.72), surfaces, 3, 1),
    overlay: 'rgba(0, 0, 0, 0.6)',
  };
}

/** Dog Park's own palettes, from `DEFAULT_ACCENT`. */
export const LIGHT: Palette = paletteFor(DEFAULT_ACCENT, 'light');
export const DARK: Palette = paletteFor(DEFAULT_ACCENT, 'dark');

/** Pastel accents, each a soft fill and an ink that reads on it. Used for role flairs, tags and avatars. */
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

/** Corner radii: soft, never round enough to look like a toy. */
export const RADIUS = { sm: 6, md: 10, lg: 14, xl: 20, pill: 999 } as const;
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
