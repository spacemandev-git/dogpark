/**
 * Turns the shared design tokens into the CSS custom properties every component uses. Colours come
 * from `@dogpark/shared/theme` as they are: the shared palettes meet WCAG AA themselves (checked in
 * theme.test.ts), so nothing is adjusted here.
 */

import { ACCENTS, DARK, FONT_FAMILY, FONT_SIZE, FONT_WEIGHT, LIGHT, RADIUS, SPACE, type Palette } from '@dogpark/shared/theme';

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
  // The bundled variable build of Nunito registers itself as 'Nunito Variable'.
  const vars: Record<string, string> = { '--font': `'Nunito Variable', ${FONT_FAMILY}` };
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

/** The whole theme stylesheet: light by default, dark when the system asks unless overridden. */
export function themeCss(): string {
  const light = paletteVars(LIGHT, 'light');
  const dark = paletteVars(DARK, 'dark');
  return [
    block(':root', { ...scaleVars(), ...light }, '  color-scheme: light;\n'),
    `@media (prefers-color-scheme: dark) {\n${block(':root:not([data-theme="light"])', dark, '  color-scheme: dark;\n')}}\n`,
    block(':root[data-theme="dark"]', dark, '  color-scheme: dark;\n'),
  ].join('\n');
}

export const THEME_BACKGROUND = { light: LIGHT.bg, dark: DARK.bg } as const;
