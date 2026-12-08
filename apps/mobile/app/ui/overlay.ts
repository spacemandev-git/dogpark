/**
 * What an open Dialog or Sheet does around the Screen's overlay layer (the grid with class
 * `screen-overlay`), on iOS:
 *
 * - Everything outside it is hidden from VoiceOver (the page behind, and the tab bar around the
 *   page), so a screen reader stays in the dialog. `accessibilityViewIsModal` alone hides only the
 *   layer's own siblings, which leaves the tab bar reachable.
 * - The status-bar strip is dimmed like the page. A page's view starts below the status bar and
 *   clips there, so no scrim inside it can reach the strip; the strip is the background of the
 *   container around the page, which is tinted with the scrim's colour while the dialog is open.
 *
 * Android draws the content under the status bar already and has no such flags; nothing changes.
 */

import { Color, type View } from '@nativescript/core';

interface Held {
  count: number;
  restore: (() => void)[];
}

const held = new WeakMap<View, Held>();

function overlayOf(view: View): View | null {
  for (let v: View | undefined = view.parent as View | undefined; v; v = v.parent as View | undefined) {
    if (v.cssClasses?.has('screen-overlay')) return v;
  }
  return null;
}

function hideAround(layer: View, restore: Held['restore']): void {
  for (let v: View = layer; v.parent; v = v.parent as View) {
    (v.parent as View).eachChildView((sibling) => {
      const native = sibling.ios as UIView | undefined;
      if (sibling !== v && native) {
        const was = native.accessibilityElementsHidden;
        native.accessibilityElementsHidden = true;
        restore.push(() => (native.accessibilityElementsHidden = was));
      }
      return true;
    });
  }
}

function rgba(color: UIColor): [number, number, number, number] {
  const r = new interop.Reference<number>(0);
  const g = new interop.Reference<number>(0);
  const b = new interop.Reference<number>(0);
  const a = new interop.Reference<number>(0);
  color.getRedGreenBlueAlpha(r, g, b, a);
  return [r.value, g.value, b.value, a.value];
}

/** Tints the nearest container above the page that shows under the status bar, as the scrim would. */
function tintStatusBar(layer: View, scrim: UIColor, restore: Held['restore']): void {
  const [sr, sg, sb, sa] = rgba(scrim);
  for (let v = layer.page?.parent as View | undefined; v; v = v.parent as View | undefined) {
    const native = v.ios as UIView | undefined;
    if (!native?.window || !native.backgroundColor) continue;
    if (native.convertRectToView(native.bounds, null).origin.y > 0) continue;
    const was = native.backgroundColor;
    const [r, g, b] = rgba(was);
    native.backgroundColor = UIColor.colorWithRedGreenBlueAlpha(r + (sr - r) * sa, g + (sg - g) * sa, b + (sb - b) * sa, 1);
    restore.push(() => (native.backgroundColor = was));
    return;
  }
}

/** Call when the dialog's view loads; returns what to call when it unloads. */
export function holdOverlay(view: View): () => void {
  if (!__IOS__) return () => {};
  const layer = overlayOf(view);
  const native = layer?.ios as UIView | undefined;
  if (!layer || !native) return () => {};
  let state = held.get(layer);
  if (!state) {
    state = { count: 0, restore: [] };
    native.accessibilityViewIsModal = true;
    state.restore.push(() => (native.accessibilityViewIsModal = false));
    hideAround(layer, state.restore);
    // The scrim is the dialog's first child; its colour is the theme's overlay colour.
    const scrim = (view as View & { getChildAt?: (i: number) => View | undefined }).getChildAt?.(0)?.style.backgroundColor;
    if (scrim instanceof Color) tintStatusBar(layer, scrim.ios, state.restore);
    held.set(layer, state);
  }
  state.count++;
  let released = false;
  return () => {
    if (released || !state) return;
    released = true;
    if (--state.count > 0) return;
    held.delete(layer);
    for (const undo of state.restore) undo();
  };
}
