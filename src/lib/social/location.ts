/**
 * Getting the device's location from anywhere a screen asks for it: "Share my location" on a
 * read-only composer, onboarding, settings, and "Use my location" on an area map. The live app
 * provides a kit built on the social client through context; the gallery provides a stand-in. Screens
 * stay free of the data layer.
 */

import type { LatLng } from '@dogpark/shared';
import { getContext, setContext } from 'svelte';

/** What the social client's `shareLocation` answers. */
export type ShareOutcome = 'shared' | 'denied' | 'unavailable';

export interface LocationKit {
  /** Asks the device (it may prompt) and records the answer as the person's last location. */
  share(): Promise<ShareOutcome>;
  /** Asks the device (it may prompt) and records nothing: a point, or why there is none. */
  here(): Promise<LatLng | Exclude<ShareOutcome, 'shared'>>;
}

const KEY = Symbol('dogpark.location');

export function provideLocation(kit: LocationKit): void {
  setContext(KEY, kit);
}

/** Null where nothing provides one: callers then hide their location buttons. */
export function useLocation(): LocationKit | null {
  return getContext<LocationKit | undefined>(KEY) ?? null;
}

/** What to tell the person when the device gave no location. Null for success. */
export function locationProblem(outcome: ShareOutcome): string | null {
  switch (outcome) {
    case 'shared':
      return null;
    case 'denied':
      return 'Location is blocked for Dog Park in this browser. Allow it in the site settings, then try again.';
    case 'unavailable':
      return 'Your location could not be found. Check that location services are on for this device, then try again.';
  }
}
