/**
 * Turns the shared design tokens into the CSS custom properties every social component uses.
 * Colours come from `@dogpark/shared/theme` as they are: the shared palettes meet WCAG AA
 * themselves (checked in theme.test.ts), so nothing is adjusted here.
 *
 * Everything is scoped to the social space's root element (`SOCIAL_ROOT`), never `:root`: the
 * stylesheet stays in the page after someone navigates back to the rest of the site, which has its
 * own design system and must look exactly as it does on a fresh load.
 */

import { ACCENTS, DARK, FONT_FAMILY, FONT_SIZE, FONT_WEIGHT, LIGHT, RADIUS, SPACE, type Palette } from '@dogpark/shared/theme';

/** The class on the element that wraps every social page. */
export const SOCIAL_ROOT = 'social-app';

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** The colour properties of one palette. */
export function paletteVars(p: Palette, mode: 'light' | 'dark'): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(p)) vars[`--${kebab(key)}`] = value;
  // Components name the faintest readable text `--ink-muted`.
  vars['--ink-muted'] = p.inkFaint;
  for (const [name, accent] of Object.entries(ACCENTS)) {
    vars[`--accent-${name}-fill`] = accent[mode].fill;
    vars[`--accent-${name}-ink`] = accent[mode].ink;
  }
  return vars;
}

export function scaleVars(): Record<string, string> {
  // Space Grotesk is self-hosted by the site's root layout (`@fontsource-variable/space-grotesk`).
  const vars: Record<string, string> = { '--font': FONT_FAMILY };
  for (const [k, v] of Object.entries(RADIUS)) vars[`--radius-${k}`] = `${v}px`;
  for (const [k, v] of Object.entries(SPACE)) vars[`--space-${k}`] = `${v / 16}rem`;
  for (const [k, v] of Object.entries(FONT_SIZE)) vars[`--text-${k}`] = `${v / 16}rem`;
  for (const [k, v] of Object.entries(FONT_WEIGHT)) vars[`--weight-${k}`] = String(v);
  return vars;
}

function block(selector: string, vars: Record<string, string>, extra = ''): string {
  const body = Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join('\n');
  return `${selector} {\n${body}\n${extra}}\n`;
}

/**
 * The whole theme stylesheet: dark by default (the site is dark), light when the social root says
 * `data-theme="light"`. While a social page is showing, the page behind it (seen when a browser
 * overscrolls) takes the same background; `:has` lets that go the moment the page leaves.
 */
export function themeCss(): string {
  const root = `.${SOCIAL_ROOT}`;
  return [
    block(root, { ...scaleVars(), ...paletteVars(DARK, 'dark') }, '  color-scheme: dark;\n'),
    block(`${root}[data-theme="light"]`, paletteVars(LIGHT, 'light'), '  color-scheme: light;\n'),
    block(`html:has(${root}), html:has(${root}) body`, { 'background-color': DARK.bg }),
    block(`html:has(${root}[data-theme="light"]), html:has(${root}[data-theme="light"]) body`, { 'background-color': LIGHT.bg }),
  ].join('\n');
}
