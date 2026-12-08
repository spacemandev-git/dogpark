/**
 * Where the phone is, for groups with a posting area. Only while the app is in use: Dog Park never
 * asks for background location. `location.android.ts` uses Android's LocationManager (no Google
 * Play services), `location.ios.ts` CoreLocation.
 */

import type { LatLng } from '@dogpark/shared';
import type { LocationPermission } from '@dogpark/client-core';

/** What the system would say if asked now. Never shows a dialog. */
export declare function locationPermission(): Promise<LocationPermission>;

/**
 * A fix good to about 100 metres: one the system already has if it is at most a few minutes old,
 * else a fresh one; with `fresh` (the person tapped "Update my location") always a fresh one.
 * Asks for permission first if it has not been asked. Null when refused, when location is off,
 * or when no fix arrives within about 15 seconds.
 */
export declare function currentLocation(options?: { fresh?: boolean }): Promise<LatLng | null>;
