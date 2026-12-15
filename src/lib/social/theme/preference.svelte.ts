/**
 * The person's theme choice on this device: light, dark, or whatever the system uses (the default).
 * The colors themselves come from the community, in `/theme.css`; this only picks the mode, which
 * is the app root's `data-theme` attribute, set by the layouts from `resolved`. The choice is kept in
 * a cookie too, so `/theme.css` paints the right background before any script runs.
 */

import { MediaQuery } from 'svelte/reactivity';
import { THEME_COOKIE, isThemeChoice, type ThemeChoice } from './tokens.ts';

export type { ThemeChoice };
const STORAGE_KEY = 'dogpark.theme';

function readStored(): ThemeChoice {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return isThemeChoice(value) ? value : 'system';
  } catch {
    return 'system';
  }
}

function writeCookie(choice: ThemeChoice): void {
  // Host-only and harmless (it names a color scheme); a year, like the stored choice.
  const secure = location.protocol === 'https:';
  const name = secure ? `__Host-${THEME_COOKIE}` : THEME_COOKIE;
  document.cookie = `${name}=${choice}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? '; Secure' : ''}`;
}

class ThemePreference {
  choice = $state<ThemeChoice>(typeof localStorage === 'undefined' ? 'system' : readStored());
  readonly #systemDark = new MediaQuery('(prefers-color-scheme: dark)', false);

  set(choice: ThemeChoice): void {
    this.choice = choice;
    try {
      if (choice === 'system') localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, choice);
      writeCookie(choice);
    } catch {
      // Private windows may refuse storage; the choice still applies for this visit.
    }
  }

  /** The mode actually showing. */
  get resolved(): 'light' | 'dark' {
    if (this.choice !== 'system') return this.choice;
    return this.#systemDark.current ? 'dark' : 'light';
  }
}

export const theme = new ThemePreference();
