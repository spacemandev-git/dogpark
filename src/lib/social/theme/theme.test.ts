// The rule: whatever accent a community picks, both palettes derived from it meet WCAG AA.
import { describe, expect, test } from 'bun:test';
import { ACCENTS, contrastRatio, paletteFor } from '@dogpark/shared/theme';
import { themeCss } from './tokens.ts';

/** Every corner of the color space a community might pick: greys, neons, near-black, near-white, and a spread of hues. */
const ACCENTS_TO_TRY = [
  '#000000', '#FFFFFF', '#808080', '#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#00FFFF', '#FF00FF',
  '#E8875B', '#6FAE8C', '#1A1A2E', '#FDF6E3', '#7F00FF', '#FF6F91', '#A0C4FF',
  ...Array.from({ length: 24 }, (_, i) => {
    // Hues all round the wheel at a few lightnesses, deterministic.
    const hue = (i * 47) % 360;
    const l = [0.25, 0.5, 0.75][i % 3]!;
    const c = (1 - Math.abs(2 * l - 1)) * 0.8;
    const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
    const [r, g, b] = hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x] : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
    const m = l - c / 2;
    return `#${[r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('')}`;
  }),
];

describe('palettes meet AA for any accent', () => {
  for (const accent of ACCENTS_TO_TRY) {
    for (const mode of ['light', 'dark'] as const) {
      test(`${accent} ${mode}`, () => {
        const p = paletteFor(accent, mode);
        const surfaces = [p.bg, p.surface, p.surfaceAlt];
        const text: [string, string[]][] = [
          [p.ink, [...surfaces, p.primary, p.dangerSoft, p.successSoft, p.warningSoft]],
          [p.inkSoft, surfaces],
          [p.inkFaint, surfaces],
          [p.primaryStrong, [...surfaces, p.onPrimary]],
          [p.primaryInk, [p.primary]],
          [p.danger, [...surfaces, p.dangerSoft]],
          [p.success, [...surfaces, p.successSoft]],
          [p.warning, [...surfaces, p.warningSoft]],
        ];
        for (const [fg, bgs] of text) for (const bg of bgs) expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
        for (const bg of surfaces) {
          expect(contrastRatio(p.controlLine, bg)).toBeGreaterThanOrEqual(3);
          expect(contrastRatio(p.focus, bg)).toBeGreaterThanOrEqual(3);
        }
      });
    }
  }

  test('flair inks read on their fills', () => {
    for (const mode of ['light', 'dark'] as const) for (const a of Object.values(ACCENTS)) expect(contrastRatio(a[mode].ink, a[mode].fill)).toBeGreaterThanOrEqual(4.5);
  });

  test('a broken accent falls back to the default instead of failing', () => {
    expect(paletteFor('not a color', 'light')).toEqual(paletteFor('#5FAE86', 'light'));
  });

  test('the stylesheet sets only the page and the app root, and the page only on a community host', () => {
    const css = themeCss('#E8875B', 'dark', true);
    const allowed = (s: string) => s.includes('.social-app') || s === 'html, body' || s === 'html:root';
    for (const selector of css.match(/^[^\s{}@][^{]*(?=\{)/gm) ?? []) expect(allowed(selector.trim())).toBe(true);
    expect(css).toContain('html:root {');
    const platform = themeCss('#E8875B', 'system', false);
    expect(platform).not.toContain('html, body {');
    expect(platform).not.toContain('html:root');
  });
});
