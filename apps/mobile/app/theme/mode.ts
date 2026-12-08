/**
 * Light and dark. Follows the system unless the person picked one in Settings. NativeScript puts
 * `ns-light` / `ns-dark` on the root view and modal roots; the stylesheet keys off those classes.
 */

import { Application, Utils, type View } from '@nativescript/core';
import { derived, writable } from 'svelte/store';
import type { Palette } from '@dogpark/shared/theme';
import { kv } from '../lib/native/kv.ts';
import { paletteFor } from './stylesheet.ts';
import type { ThemePreference } from '../data/types.ts';

const KEY = 'theme';

function stored(): ThemePreference {
  const v = kv.get(KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}

export const themePreference = writable<ThemePreference>(stored());
const systemMode = writable<'light' | 'dark'>('light');

/** The mode in effect now. */
export const themeMode = derived([themePreference, systemMode], ([pref, sys]) => (pref === 'system' ? sys : pref));
/** Colours for code that paints native views directly. */
export const palette = derived(themeMode, (mode): Palette => paletteFor(mode));

let current: ThemePreference = stored();

function rootView(): View | undefined {
  return Application.getRootView();
}

function apply() {
  const sys = (Application.systemAppearance() ?? 'light') as 'light' | 'dark';
  systemMode.set(sys);
  const mode = current === 'system' ? sys : current;
  Application.setAutoSystemAppearanceChanged(current === 'system');
  if (__ANDROID__) {
    // Native dialogs and pickers follow the choice too. The activity declares uiMode in
    // configChanges, so this reconfigures rather than recreating it.
    const D = androidx.appcompat.app.AppCompatDelegate;
    D.setDefaultNightMode(current === 'system' ? D.MODE_NIGHT_FOLLOW_SYSTEM : current === 'dark' ? D.MODE_NIGHT_YES : D.MODE_NIGHT_NO);
  }
  const root = rootView();
  if (root) Application.systemAppearanceChanged(root, mode);
  if (__IOS__) {
    // Native controls (date pickers, alerts, the keyboard) follow too.
    const window = Utils.ios.getWindow();
    // UIUserInterfaceStyle is an ambient const enum, which isolated transpilation cannot inline:
    // 0 Unspecified, 1 Light, 2 Dark.
    if (window) window.overrideUserInterfaceStyle = (current === 'system' ? 0 : current === 'dark' ? 2 : 1) as UIUserInterfaceStyle;
  }
}

export function setThemePreference(pref: ThemePreference): void {
  current = pref;
  kv.set(KEY, pref);
  themePreference.set(pref);
  apply();
}

/** Call once at launch. */
export function initTheme(): void {
  Application.on(Application.systemAppearanceChangedEvent, (args) => {
    systemMode.set(args.newValue as 'light' | 'dark');
    if (current !== 'system') apply();
  });
  Application.on(Application.launchEvent, () => setTimeout(apply));
  Application.on(Application.displayedEvent, apply);
}
