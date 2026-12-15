// Checks that every colour pair the web app relies on meets WCAG AA with the shared tokens as they are.
import { describe, expect, test } from 'bun:test';
import { ACCENTS, DARK, LIGHT } from '@dogpark/shared/theme';
import { contrastRatio } from './contrast.ts';
import { paletteVars, themeCss } from './tokens.ts';

describe('contrast', () => {
  test('ratio of black on white is 21', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
  });
});

for (const [mode, p] of [['light', LIGHT], ['dark', DARK]] as const) {
  describe(`${mode} theme`, () => {
    const v = paletteVars(p, mode);
    const surfaces = [p.bg, p.surface, p.surfaceAlt];
    const text: [string, string[]][] = [
      ['--ink', surfaces],
      ['--ink-soft', surfaces],
      ['--ink-muted', surfaces],
      ['--ink-faint', surfaces],
      ['--primary-strong', [...surfaces, v['--on-primary']!]],
      ['--primary-ink', [p.primary]],
      ['--danger', [...surfaces, p.dangerSoft]],
      ['--success', [...surfaces, p.successSoft]],
      ['--warning', [...surfaces, p.warningSoft]],
      ['--ink', [p.primary, p.dangerSoft, p.successSoft, p.warningSoft]],
    ];
    for (const [token, bgs] of text) {
      test(`${token} reads at AA`, () => {
        for (const bg of bgs) expect(contrastRatio(v[token]!, bg)).toBeGreaterThanOrEqual(4.5);
      });
    }
    test('controls and focus ring reach 3:1', () => {
      for (const bg of surfaces) {
        expect(contrastRatio(v['--control-line']!, bg)).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(v['--focus']!, bg)).toBeGreaterThanOrEqual(3);
      }
    });
    test('accent inks read on their fills', () => {
      for (const accent of Object.values(ACCENTS)) {
        expect(contrastRatio(accent[mode].ink, accent[mode].fill)).toBeGreaterThanOrEqual(4.5);
      }
    });
  });
}

test('theme css has both modes, scoped to the social root', () => {
  const css = themeCss();
  expect(css).toContain('.social-app {');
  expect(css).toContain('.social-app[data-theme="light"]');
  expect(css).toContain('--accent-lavender-fill');
  // Nothing may style the site's own pages: every rule names the social root.
  for (const selector of css.match(/^[^\s{}][^{]*(?=\{)/gm) ?? []) expect(selector).toContain('.social-app');
});
