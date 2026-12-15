/**
 * The person's theme choice for the social space on this device: dark (the default, like the rest
 * of the site), light, or whatever the system uses. Adds the generated token stylesheet while the
 * social space is mounted and takes it out again on the way back to the site's own pages (every rule
 * in it is scoped to the social root anyway). The mode itself is the social root's `data-theme`
 * attribute, set by the social layout from `resolved`; nothing is written on `<html>`.
 *
 * The browser chrome colour (`theme-color`) is left as the site set it: the site's nav is at the
 * top of the social pages too, dark in either mode, and the chrome matches the nav.
 */

import { MediaQuery } from 'svelte/reactivity';
import { themeCss } from './tokens.ts';

export type ThemeChoice = 'system' | 'light' | 'dark';
const STORAGE_KEY = 'dogpark.theme';
const STYLE_ID = 'dogpark-social-theme';

function readStored(): ThemeChoice {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === 'light' || value === 'system' ? value : 'dark';
  } catch {
    return 'dark';
  }
}

function themeStyle(): HTMLStyleElement {
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = themeCss();
  return style;
}

class ThemePreference {
  // Read at once (this module only loads in the browser), so the first frame is already right.
  choice = $state<ThemeChoice>(readStored());
  readonly #systemDark = new MediaQuery('(prefers-color-scheme: dark)', true);

  /** Call when the social space mounts; the function it returns undoes it. */
  install(): () => void {
    const style = document.getElementById(STYLE_ID) ?? document.head.appendChild(themeStyle());
    this.choice = readStored();
    return () => style.remove();
  }

  set(choice: ThemeChoice): void {
    this.choice = choice;
    try {
      if (choice === 'dark') localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, choice);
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
