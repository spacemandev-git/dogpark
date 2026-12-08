/**
 * The person's theme choice on this device: follow the system, or force light or dark. Installs the
 * generated token stylesheet once and keeps `<html data-theme>` and the browser chrome colour in step.
 */

import { THEME_BACKGROUND, themeCss } from './tokens.ts';

export type ThemeChoice = 'system' | 'light' | 'dark';
const STORAGE_KEY = 'dogpark.theme';

function readStored(): ThemeChoice {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
}

class ThemePreference {
  choice = $state<ThemeChoice>('system');

  install(): void {
    if (typeof document === 'undefined') return;
    if (!document.getElementById('dogpark-theme')) {
      const style = document.createElement('style');
      style.id = 'dogpark-theme';
      style.textContent = themeCss();
      document.head.prepend(style);
    }
    this.choice = readStored();
    this.apply();
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.apply());
  }

  set(choice: ThemeChoice): void {
    this.choice = choice;
    try {
      if (choice === 'system') localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, choice);
    } catch {
      // Private windows may refuse storage; the choice still applies for this visit.
    }
    this.apply();
  }

  /** The mode actually showing. */
  get resolved(): 'light' | 'dark' {
    if (this.choice !== 'system') return this.choice;
    if (typeof window === 'undefined') return 'light';
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  private apply(): void {
    const root = document.documentElement;
    if (this.choice === 'system') delete root.dataset.theme;
    else root.dataset.theme = this.choice;
    let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'theme-color';
      document.head.append(meta);
    }
    meta.content = THEME_BACKGROUND[this.resolved];
  }
}

export const theme = new ThemePreference();
