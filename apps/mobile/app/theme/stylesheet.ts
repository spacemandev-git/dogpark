/**
 * Builds the app's NativeScript stylesheet from the shared design tokens (`@dogpark/shared/theme`),
 * so no colour is written down twice. Every colour rule is emitted once per palette, scoped under the
 * root class NativeScript puts on the root view and on every modal root (`ns-light` / `ns-dark`).
 *
 * Flat: nothing here sets a shadow, an elevation or a gradient. Depth is tonal fills and 1px lines.
 */

import { ACCENTS, DARK, FONT_SIZE, FONT_WEIGHT, LIGHT, RADIUS, SPACE, type Palette } from '@dogpark/shared/theme';
import { FLAIR_COLORS, type FlairColor } from '@dogpark/shared';

type Decls = Record<string, string | number>;
type Mode = 'light' | 'dark';

/** The icon font bundled in `app/fonts`. iOS looks fonts up by family name, Android by file name. */
export const ICON_FONT = "'Material Icons Round', 'MaterialIconsRound-Regular'";

/** Smallest touch target, in DIPs: Apple's 44pt rounded up to Material's 48dp. */
export const TOUCH = 48;

/** `#RRGGBB` as `rgba(…)`: NativeScript reads eight-digit hex as ARGB, not the CSS order. */
function withAlpha(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function decls(d: Decls): string {
  return Object.entries(d)
    .map(([k, v]) => `${k}: ${v};`)
    .join(' ');
}

function rule(selector: string, d: Decls): string {
  return `${selector} { ${decls(d)} }`;
}

/** A rule whose values depend on the palette: one copy per mode. `self` also matches the root element itself. */
function themed(selector: string, build: (p: Palette, mode: Mode) => Decls, self = false): string {
  const out: string[] = [];
  for (const [mode, palette] of [
    ['light', LIGHT],
    ['dark', DARK],
  ] as const) {
    const scoped = selector
      .split(',')
      .map((s) => s.trim())
      .flatMap((s) => (self ? [`.ns-${mode} ${s}`, `.ns-${mode}${s.startsWith('.') ? s : `.${s}`}`] : [`.ns-${mode} ${s}`]));
    out.push(rule(scoped.join(', '), build(palette, mode)));
  }
  return out.join('\n');
}

function accent(color: FlairColor, mode: Mode) {
  return ACCENTS[color][mode];
}

export function buildStylesheet(): string {
  const css: string[] = [];

  // ----- Base ------------------------------------------------------------------------------------
  // Colour is inherited in NativeScript, so text takes the page's ink unless a container says otherwise
  // (an alert, a tinted chip): that is why Label itself gets no colour here.
  css.push(themed('Page, .page', (p) => ({ 'background-color': p.bg, color: p.ink }), true));
  css.push(themed('TextField, TextView', (p) => ({ color: p.ink })));
  css.push(rule('Label', { 'font-size': FONT_SIZE.md }));
  css.push(
    themed('ActionBar', (p) => ({ 'background-color': p.bg, color: p.ink, 'border-bottom-width': 0 })),
  );
  css.push(rule('ActionBar', { 'font-size': FONT_SIZE.lg, 'font-weight': FONT_WEIGHT.bold }));
  css.push(themed('ActionItem, NavigationButton', (p) => ({ color: p.primaryStrong })));

  // ----- Type ------------------------------------------------------------------------------------
  for (const [name, size] of Object.entries(FONT_SIZE)) css.push(rule(`.t-${name}`, { 'font-size': size }));
  for (const [name, weight] of Object.entries(FONT_WEIGHT)) css.push(rule(`.w-${name}`, { 'font-weight': weight }));
  css.push(themed('.ink', (p) => ({ color: p.ink })));
  css.push(themed('.soft', (p) => ({ color: p.inkSoft })));
  css.push(themed('.faint', (p) => ({ color: p.inkFaint })));
  css.push(themed('.link, .brand', (p) => ({ color: p.primaryStrong })));
  css.push(themed('.danger', (p) => ({ color: p.danger })));
  css.push(themed('.success', (p) => ({ color: p.success })));
  css.push(themed('.warning', (p) => ({ color: p.warning })));
  css.push(rule('.icon', { 'font-family': ICON_FONT, 'font-size': 24, 'text-align': 'center' }));
  css.push(rule('.icon-sm', { 'font-size': 18 }));
  css.push(rule('.icon-lg', { 'font-size': 32 }));
  css.push(rule('.icon-xl', { 'font-size': 48 }));
  css.push(rule('.h1', { 'font-size': FONT_SIZE.xxl, 'font-weight': FONT_WEIGHT.bold }));
  css.push(rule('.h2', { 'font-size': FONT_SIZE.xl, 'font-weight': FONT_WEIGHT.bold }));
  css.push(rule('.h3', { 'font-size': FONT_SIZE.lg, 'font-weight': FONT_WEIGHT.semibold }));
  css.push(rule('.caption', { 'font-size': FONT_SIZE.sm }));
  css.push(rule('.overline', { 'font-size': FONT_SIZE.xs, 'font-weight': FONT_WEIGHT.bold, 'letter-spacing': 0.06 }));

  // ----- Surfaces --------------------------------------------------------------------------------
  css.push(themed('.surface', (p) => ({ 'background-color': p.surface })));
  css.push(themed('.surface-alt', (p) => ({ 'background-color': p.surfaceAlt })));
  css.push(themed('.bg', (p) => ({ 'background-color': p.bg })));
  css.push(themed('.divider', (p) => ({ 'background-color': p.line })));
  css.push(rule('.divider', { height: 1 }));
  css.push(themed('.card', (p) => ({ 'background-color': p.surface, 'border-color': p.line })));
  css.push(rule('.card', { 'border-width': 1, 'border-radius': RADIUS.lg, padding: SPACE.lg }));
  css.push(themed('.well', (p) => ({ 'background-color': p.surfaceAlt })));
  css.push(rule('.well', { 'border-radius': RADIUS.md, padding: SPACE.md }));
  css.push(themed('.tint', (p) => ({ 'background-color': p.primary, color: p.primaryInk })));
  css.push(themed('.tint-ink', (p) => ({ color: p.primaryInk })));

  // ----- Buttons ---------------------------------------------------------------------------------
  css.push(
    rule('Button', {
      'text-transform': 'none',
      'android-elevation': 0,
      'android-dynamic-elevation-offset': 0,
      'border-width': 0,
    }),
  );
  css.push(
    rule('.btn', {
      height: TOUCH,
      'min-width': TOUCH,
      'border-radius': RADIUS.md,
      'font-size': FONT_SIZE.md,
      'font-weight': FONT_WEIGHT.semibold,
      'padding-left': SPACE.lg,
      'padding-right': SPACE.lg,
    }),
  );
  css.push(rule('.btn-sm', { height: 36, 'font-size': FONT_SIZE.sm, 'padding-left': SPACE.md, 'padding-right': SPACE.md }));
  css.push(themed('.btn-primary', (p) => ({ 'background-color': p.primaryStrong, color: p.onPrimary })));
  css.push(themed('.btn-soft', (p) => ({ 'background-color': p.primary, color: p.primaryInk })));
  css.push(themed('.btn-quiet', (p) => ({ 'background-color': p.surfaceAlt, color: p.ink })));
  css.push(themed('.btn-ghost', (p) => ({ 'background-color': 'transparent', color: p.primaryStrong })));
  css.push(themed('.btn-danger', (p) => ({ 'background-color': p.dangerSoft, color: p.danger })));
  css.push(themed('.btn-primary[isEnabled=false], .btn-soft[isEnabled=false]', (p) => ({ 'background-color': p.surfaceAlt, color: p.inkFaint })));
  css.push(rule('.icon-btn', { width: TOUCH, height: TOUCH, 'border-radius': RADIUS.pill, 'font-family': ICON_FONT, 'font-size': 24, padding: 0 }));
  css.push(themed('.icon-btn', (p) => ({ 'background-color': 'transparent', color: p.ink })));
  css.push(themed('.icon-btn.on', (p) => ({ 'background-color': p.primary, color: p.primaryInk })));
  css.push(themed('.fab', (p) => ({ 'background-color': p.primaryStrong, color: p.onPrimary })));
  css.push(rule('.fab', { width: 56, height: 56, 'border-radius': RADIUS.lg, 'font-family': ICON_FONT, 'font-size': 26 }));

  // ----- Fields ----------------------------------------------------------------------------------
  css.push(
    themed('.field', (p) => ({
      'background-color': p.surface,
      'border-color': p.line,
      color: p.ink,
      'placeholder-color': p.inkFaint,
    })),
  );
  css.push(
    rule('.field', {
      'border-width': 1,
      'border-radius': RADIUS.md,
      'min-height': TOUCH,
      'font-size': FONT_SIZE.md,
      padding: `${SPACE.md} ${SPACE.lg}`,
    }),
  );
  css.push(rule('TextView.field', { 'min-height': 120 }));
  css.push(themed('.field.invalid', (p) => ({ 'border-color': p.danger })));
  css.push(themed('.field:focus', (p) => ({ 'border-color': p.focus })));
  css.push(rule('.field-label', { 'font-size': FONT_SIZE.sm, 'font-weight': FONT_WEIGHT.semibold, 'margin-bottom': SPACE.xs }));
  css.push(rule('.field-help', { 'font-size': FONT_SIZE.sm, 'margin-top': SPACE.xs }));
  css.push(themed('SearchBar', (p) => ({ 'background-color': p.bg, color: p.ink, 'text-field-background-color': p.surfaceAlt, 'text-field-hint-color': p.inkFaint })));

  // ----- Toggles ---------------------------------------------------------------------------------
  css.push(themed('Switch', (p) => ({ color: p.surface, 'background-color': p.primaryStrong, 'off-background-color': p.line })));

  // ----- Chips, flairs, avatars ------------------------------------------------------------------
  css.push(rule('.chip', { 'border-radius': RADIUS.pill, padding: `${SPACE.sm} ${SPACE.md}`, 'font-size': FONT_SIZE.sm, 'font-weight': FONT_WEIGHT.semibold, height: 36 }));
  css.push(themed('.chip', (p) => ({ 'background-color': p.surfaceAlt, color: p.inkSoft })));
  css.push(themed('.chip.on', (p) => ({ 'background-color': p.primary, color: p.primaryInk })));
  css.push(rule('.flair', { 'border-radius': RADIUS.pill, padding: `2 ${SPACE.sm}`, 'font-size': FONT_SIZE.xs, 'font-weight': FONT_WEIGHT.bold }));
  css.push(rule('.avatar', { 'border-radius': RADIUS.pill, 'text-align': 'center', 'vertical-align': 'middle', 'font-weight': FONT_WEIGHT.bold }));
  css.push(rule('.banner', { 'border-radius': RADIUS.lg }));
  for (const color of FLAIR_COLORS) {
    css.push(themed(`.accent-${color}`, (_p, mode) => ({ 'background-color': accent(color, mode).fill, color: accent(color, mode).ink })));
  }
  css.push(rule('.badge', { 'border-radius': RADIUS.pill, 'min-width': 20, height: 20, 'font-size': FONT_SIZE.xs, 'font-weight': FONT_WEIGHT.bold, 'text-align': 'center', padding: '0 6' }));
  css.push(themed('.badge', (p) => ({ 'background-color': p.danger, color: p.surface })));

  // ----- Rows and segmented tabs -----------------------------------------------------------------
  css.push(rule('.row', { 'min-height': 56, padding: `${SPACE.md} ${SPACE.lg}` }));
  css.push(themed('.row', (p) => ({ 'background-color': p.surface })));
  css.push(themed('.row-quiet', (p) => ({ 'background-color': 'transparent' })));
  css.push(rule('.seg', { 'border-radius': RADIUS.md, padding: 4 }));
  css.push(themed('.seg', (p) => ({ 'background-color': p.surfaceAlt })));
  css.push(rule('.seg-item', { 'border-radius': RADIUS.sm, height: 40, 'font-size': FONT_SIZE.sm, 'font-weight': FONT_WEIGHT.semibold, 'text-align': 'center', 'padding-left': SPACE.md, 'padding-right': SPACE.md }));
  css.push(themed('.seg-item', (p) => ({ color: p.inkSoft, 'background-color': 'transparent' })));
  css.push(themed('.seg-item.on', (p) => ({ color: p.ink, 'background-color': p.surface })));

  // ----- Tab bar ---------------------------------------------------------------------------------
  css.push(themed('.tabbar', (p) => ({ 'background-color': p.surface, 'border-color': p.line })));
  css.push(rule('.tabbar', { 'border-top-width': 1 }));
  css.push(rule('.tab', { 'min-height': 56, 'padding-top': 6, 'padding-bottom': 4 }));
  css.push(rule('.tab-pill', { 'border-radius': RADIUS.pill, width: 56, height: 30, 'font-family': ICON_FONT, 'font-size': 22, 'text-align': 'center' }));
  css.push(themed('.tab .tab-pill', (p) => ({ color: p.inkSoft, 'background-color': 'transparent' })));
  css.push(themed('.tab.on .tab-pill', (p) => ({ color: p.primaryInk, 'background-color': p.primary })));
  css.push(rule('.tab-label', { 'font-size': 11, 'font-weight': FONT_WEIGHT.semibold, 'text-align': 'center', 'margin-top': 2 }));
  css.push(themed('.tab .tab-label', (p) => ({ color: p.inkSoft })));
  css.push(themed('.tab.on .tab-label', (p) => ({ color: p.ink })));

  // ----- Feedback --------------------------------------------------------------------------------
  css.push(rule('.alert', { 'border-radius': RADIUS.md, padding: SPACE.md, 'font-size': FONT_SIZE.sm }));
  css.push(themed('.alert-error', (p) => ({ 'background-color': p.dangerSoft, color: p.danger })));
  css.push(themed('.alert-warn', (p) => ({ 'background-color': p.warningSoft, color: p.warning })));
  css.push(themed('.alert-ok', (p) => ({ 'background-color': p.successSoft, color: p.success })));
  css.push(themed('.alert-info', (p) => ({ 'background-color': p.primary, color: p.primaryInk })));
  css.push(rule('.toast', { 'border-radius': RADIUS.md, padding: `${SPACE.md} ${SPACE.lg}`, 'font-size': FONT_SIZE.sm, 'font-weight': FONT_WEIGHT.semibold }));
  css.push(themed('.toast', (p) => ({ 'background-color': p.ink, color: p.bg })));
  css.push(themed('.toast.error', (p) => ({ 'background-color': p.danger, color: p.surface })));
  css.push(themed('.skel', (p) => ({ 'background-color': p.surfaceAlt })));
  css.push(rule('.skel', { 'border-radius': RADIUS.sm }));
  css.push(themed('.scrim', (p) => ({ 'background-color': p.overlay })));
  css.push(themed('.sheet', (p) => ({ 'background-color': p.surface })));
  css.push(rule('.sheet', { 'border-top-left-radius': RADIUS.xl, 'border-top-right-radius': RADIUS.xl, padding: SPACE.xl }));
  css.push(themed('.dialog', (p) => ({ 'background-color': p.surface })));
  css.push(rule('.dialog', { 'border-radius': RADIUS.xl, padding: SPACE.xl, margin: SPACE.xl }));
  css.push(themed('.grabber', (p) => ({ 'background-color': p.line })));

  // ----- Chat ------------------------------------------------------------------------------------
  css.push(rule('.bubble', { 'border-radius': RADIUS.lg, padding: `${SPACE.sm} ${SPACE.md}` }));
  css.push(themed('.bubble.mine', (p) => ({ 'background-color': p.primary, color: p.primaryInk })));
  css.push(themed('.bubble.theirs', (p) => ({ 'background-color': p.surface, 'border-color': p.line })));
  css.push(rule('.bubble.theirs', { 'border-width': 1 }));
  css.push(themed('.unread-line', (p) => ({ 'background-color': p.danger })));
  css.push(themed('.reply-quote', (p) => ({ 'border-color': p.primaryStrong, 'background-color': p.surfaceAlt })));
  css.push(rule('.reply-quote', { 'border-left-width': 3, padding: `${SPACE.xs} ${SPACE.sm}`, 'border-radius': 4 }));
  css.push(themed('.composer', (p) => ({ 'background-color': p.bg, 'border-color': p.line })));
  css.push(rule('.composer', { 'border-top-width': 1, padding: SPACE.sm }));
  css.push(themed('.thread-line', (p) => ({ 'background-color': p.line })));

  // ----- Spacing helpers -------------------------------------------------------------------------
  for (const [name, value] of Object.entries(SPACE)) {
    css.push(rule(`.p-${name}`, { padding: value }));
    css.push(rule(`.px-${name}`, { 'padding-left': value, 'padding-right': value }));
    css.push(rule(`.py-${name}`, { 'padding-top': value, 'padding-bottom': value }));
    css.push(rule(`.mt-${name}`, { 'margin-top': value }));
    css.push(rule(`.mb-${name}`, { 'margin-bottom': value }));
    css.push(rule(`.ml-${name}`, { 'margin-left': value }));
    css.push(rule(`.mr-${name}`, { 'margin-right': value }));
  }
  // ----- Map (components/AreaMap.svelte) --------------------------------------------------------
  css.push(themed('.map', (p) => ({ 'background-color': p.surfaceAlt, 'border-color': p.line })));
  css.push(rule('.map', { 'border-width': 1, 'border-radius': RADIUS.lg }));
  // The area: a line in the brand colour over a faint fill of it, so streets stay readable.
  css.push(themed('.map-area', (p) => ({ 'border-color': p.primaryStrong, 'background-color': withAlpha(p.primaryStrong, 0.14) })));
  css.push(rule('.map-area', { 'border-width': 2 }));
  css.push(themed('.map-mark', (p) => ({ 'background-color': p.primaryStrong })));
  css.push(themed('.map-attrib', (p) => ({ 'background-color': withAlpha(p.surface, 0.85), color: p.inkSoft })));
  css.push(rule('.map-attrib', { 'font-size': FONT_SIZE.xs, padding: '2 6', 'border-radius': RADIUS.sm }));
  css.push(themed('.map-btn', (p) => ({ 'background-color': p.surface, 'border-color': p.line })));
  css.push(rule('.map-btn', { 'border-width': 1, 'border-radius': RADIUS.md }));

  css.push(rule('.rounded', { 'border-radius': RADIUS.md }));
  css.push(rule('.rounded-lg', { 'border-radius': RADIUS.lg }));
  css.push(rule('.center', { 'text-align': 'center' }));

  return css.join('\n');
}

/** Palette for code that sets colours directly on native views (status bar, QR codes, the scanner frame). */
export function paletteFor(mode: Mode): Palette {
  return mode === 'dark' ? DARK : LIGHT;
}
