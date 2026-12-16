// The rule: whatever accent a community picks, both palettes derived from it meet WCAG AA.
import { describe, expect, test } from 'bun:test';
import { ACCENTS, contrastRatio, DEFAULT_ACCENT, paletteFor } from '@dogpark/shared/theme';
import { themeCss } from './tokens.ts';

/** Dog Park's own, then corners of the color space a community might pick: greys, neons, near-black, near-white, pastels. */
const ACCENTS_TO_TRY = [DEFAULT_ACCENT, '#000000', '#FFFFFF', '#808080', '#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#00FFFF', '#FF00FF', '#1A1A2E', '#FDF6E3', '#7F00FF', '#A0C4FF'];

describe('palettes meet AA for any accent', () => {
  test('every text, control and focus colour on the surfaces it sits on, light and dark', () => {
    for (const accent of ACCENTS_TO_TRY) {
      for (const mode of ['light', 'dark'] as const) {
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
        const low: string[] = [];
        for (const [fg, bgs] of text) for (const bg of bgs) if (contrastRatio(fg, bg) < 4.5) low.push(`${accent} ${mode}: ${fg} on ${bg}`);
        for (const bg of surfaces) for (const line of [p.controlLine, p.focus]) if (contrastRatio(line, bg) < 3) low.push(`${accent} ${mode}: ${line} on ${bg}`);
        expect(low).toEqual([]);
      }
    }
  });

  test('flair inks read on their fills', () => {
    for (const mode of ['light', 'dark'] as const) for (const a of Object.values(ACCENTS)) expect(contrastRatio(a[mode].ink, a[mode].fill)).toBeGreaterThanOrEqual(4.5);
  });

  test('a broken accent falls back to the default instead of failing', () => {
    expect(paletteFor('not a color', 'light')).toEqual(paletteFor(DEFAULT_ACCENT, 'light'));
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
