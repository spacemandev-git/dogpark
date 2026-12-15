/**
 * Turns the shared design tokens and a community's accent into the CSS custom properties every
 * social component uses. The palettes come from `paletteFor`, which already meets WCAG AA for any
 * accent (checked in theme.test.ts), so nothing is adjusted here.
 *
 * Served as `/theme.css` by each host (`routes/theme.css`), linked from `app.html`, so the colors
 * are there before the first paint and the page never shows another community's, or none.
 * Everything but the page background is scoped to the app's root element (`SOCIAL_ROOT`).
 */

import { ACCENTS, FONT_FAMILY, FONT_SIZE, FONT_WEIGHT, RADIUS, SPACE, paletteFor, type Palette } from '@dogpark/shared/theme';

/** The class on the element that wraps every page of a community's app. */
export const SOCIAL_ROOT = 'social-app';

export type ThemeChoice = 'system' | 'light' | 'dark';

/** The cookie the theme choice is kept in, so `/theme.css` can paint the right background before any script. */
export const THEME_COOKIE = 'theme';

export function isThemeChoice(value: unknown): value is ThemeChoice {
  return value === 'system' || value === 'light' || value === 'dark';
}

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** The color properties of one palette. */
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
  const vars: Record<string, string> = { '--font': FONT_FAMILY };
  for (const [k, v] of Object.entries(RADIUS)) vars[`--radius-${k}`] = `${v}px`;
  for (const [k, v] of Object.entries(SPACE)) vars[`--space-${k}`] = `${v / 16}rem`;
  for (const [k, v] of Object.entries(FONT_SIZE)) vars[`--text-${k}`] = `${v / 16}rem`;
  for (const [k, v] of Object.entries(FONT_WEIGHT)) vars[`--weight-${k}`] = String(v);
  return vars;
}

/**
 * The page-level colors a community's host gives the pages outside the app (sign-in, errors,
 * offline) and the install and update cards, under the names the shared page styles use
 * (`components/site/site.css`), so every page on the host wears the community's colors.
 */
function pageVars(p: Palette): Record<string, string> {
  return {
    '--bg': p.bg,
    '--surface': p.surface,
    '--surface-alt': p.surfaceAlt,
    '--line': p.line,
    '--control': p.controlLine,
    '--ink': p.ink,
    '--ink-soft': p.inkSoft,
    '--accent': p.primary,
    '--accent-ink': p.primaryInk,
    '--accent-strong': p.primaryStrong,
    '--on-accent': p.onPrimary,
    '--danger': p.danger,
    '--danger-soft': p.dangerSoft,
    '--focus': p.focus,
  };
}

function block(selector: string, vars: Record<string, string>, extra = ''): string {
  const body = Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join('\n');
  return `${selector} {\n${body}\n${extra}}\n`;
}

/**
 * The whole theme stylesheet for one accent. The app root carries `data-theme` (the mode showing,
 * set by the layout); before any script has run, the page background follows `choice`, the
 * person's choice on this device, or the system's setting (`paintPage`: only on a community's host;
 * the platform's pages have their own).
 */
export function themeCss(accent: string, choice: ThemeChoice = 'system', paintPage = true): string {
  const root = `.${SOCIAL_ROOT}`;
  const light = paletteFor(accent, 'light');
  const dark = paletteFor(accent, 'dark');
  // `html:root` outranks the shared page styles' `:root`, whichever stylesheet loads last.
  const page = (p: Palette, scheme: string) =>
    block('html:root', pageVars(p), `  color-scheme: ${scheme};\n`) + block('html, body', { 'background-color': p.bg, color: p.ink });
  // A root not yet marked with a mode (a server-rendered page before its script runs) follows the
  // choice, or the system, so it never shows the other mode first.
  const unmarked = (p: Palette, scheme: string) => block(`${root}:not([data-theme])`, paletteVars(p, scheme as 'light' | 'dark'), `  color-scheme: ${scheme};\n`);
  const before =
    choice === 'system'
      ? `${page(light, 'light')}@media (prefers-color-scheme: dark) {\n${page(dark, 'dark')}${unmarked(dark, 'dark')}}\n`
      : page(choice === 'dark' ? dark : light, choice) + (choice === 'dark' ? unmarked(dark, 'dark') : '');
  return [
    paintPage ? before : '',
    block(root, { ...scaleVars(), ...paletteVars(light, 'light') }, '  color-scheme: light;\n'),
    block(`${root}[data-theme="dark"]`, paletteVars(dark, 'dark'), '  color-scheme: dark;\n'),
    // Once the app shows a mode, the whole page follows it, whatever the system says.
    block(`html:has(${root}[data-theme="light"]), html:has(${root}[data-theme="light"]) body`, { 'background-color': light.bg }),
    block(`html:has(${root}[data-theme="dark"]), html:has(${root}[data-theme="dark"]) body`, { 'background-color': dark.bg }),
    paintPage ? block(`html:root:has(${root}[data-theme="light"])`, pageVars(light), '  color-scheme: light;\n') : '',
    paintPage ? block(`html:root:has(${root}[data-theme="dark"])`, pageVars(dark), '  color-scheme: dark;\n') : '',
  ].join('\n');
}
