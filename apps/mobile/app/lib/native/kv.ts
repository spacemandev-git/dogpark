/** Plain key-value storage for non-secret preferences (theme, last tab). Backed by ApplicationSettings. */

import { ApplicationSettings } from '@nativescript/core';

export const kv = {
  get(key: string): string | null {
    return ApplicationSettings.hasKey(key) ? ApplicationSettings.getString(key) : null;
  },
  set(key: string, value: string): void {
    ApplicationSettings.setString(key, value);
  },
  remove(key: string): void {
    ApplicationSettings.remove(key);
  },
};
