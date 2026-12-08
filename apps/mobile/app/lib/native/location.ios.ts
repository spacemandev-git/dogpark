/**
 * Where the phone is, on iOS, for groups with a posting area. CoreLocation with "when in use"
 * permission only, at hundred-metre accuracy, which is all a posting area needs and is quick.
 */

import type { LatLng } from '@dogpark/shared';
import type { LocationPermission } from '@dogpark/client-core';

const MAX_AGE_MS = 5 * 60_000;
const FIX_TIMEOUT_MS = 15_000;
/** How long the permission dialog may stay unanswered before giving up. */
const ASK_TIMEOUT_MS = 120_000;

@NativeClass()
class LocationDelegate extends NSObject implements CLLocationManagerDelegate {
  static ObjCProtocols = [CLLocationManagerDelegate];

  onAuthorization?: () => void;
  onFix?: (fix: CLLocation | null) => void;

  locationManagerDidChangeAuthorization(_manager: CLLocationManager): void {
    this.onAuthorization?.();
  }

  locationManagerDidUpdateLocations(_manager: CLLocationManager, locations: NSArray<CLLocation>): void {
    this.onFix?.(locations.count > 0 ? locations.lastObject : null);
  }

  locationManagerDidFailWithError(_manager: CLLocationManager, _error: NSError): void {
    this.onFix?.(null);
  }
}

// Kept for the life of the app: CoreLocation only calls a delegate while its manager is alive.
let manager: CLLocationManager | null = null;
let delegate: LocationDelegate | null = null;

function shared(): { manager: CLLocationManager; delegate: LocationDelegate } {
  if (!manager || !delegate) {
    delegate = LocationDelegate.new() as LocationDelegate;
    manager = CLLocationManager.new();
    manager.delegate = delegate;
    manager.desiredAccuracy = kCLLocationAccuracyHundredMeters;
  }
  return { manager, delegate };
}

/** CLAuthorizationStatus is an ambient const enum, which isolated transpilation cannot inline. */
function status(): number {
  return shared().manager.authorizationStatus as number;
}

function permissionOf(value: number): LocationPermission {
  // 0 NotDetermined, 1 Restricted, 2 Denied, 3 Always, 4 WhenInUse.
  if (value === 3 || value === 4) return 'granted';
  if (value === 0) return 'prompt';
  return 'denied';
}

export function locationPermission(): Promise<LocationPermission> {
  return Promise.resolve(permissionOf(status()));
}

function ask(): Promise<LocationPermission> {
  return new Promise((resolve) => {
    const { manager: m, delegate: d } = shared();
    const finish = () => {
      const now = permissionOf(status());
      // The delegate also hears the status it already had; wait for the answer.
      if (now === 'prompt') return;
      clearTimeout(timer);
      d.onAuthorization = undefined;
      resolve(now);
    };
    const timer = setTimeout(() => {
      d.onAuthorization = undefined;
      resolve(permissionOf(status()));
    }, ASK_TIMEOUT_MS);
    d.onAuthorization = finish;
    m.requestWhenInUseAuthorization();
  });
}

function freshFix(): Promise<CLLocation | null> {
  return new Promise((resolve) => {
    const { manager: m, delegate: d } = shared();
    const finish = (fix: CLLocation | null) => {
      clearTimeout(timer);
      d.onFix = undefined;
      resolve(fix);
    };
    const timer = setTimeout(() => {
      m.stopUpdatingLocation();
      finish(null);
    }, FIX_TIMEOUT_MS);
    d.onFix = finish;
    m.requestLocation();
  });
}

function toLatLng(fix: CLLocation): LatLng {
  return { latitude: fix.coordinate.latitude, longitude: fix.coordinate.longitude };
}

/** One request at a time of each kind: a fresh ask must not be answered by a cached one. */
const pending = new Map<boolean, Promise<LatLng | null>>();

async function locate(fresh: boolean): Promise<LatLng | null> {
  let permission = permissionOf(status());
  if (permission === 'prompt') permission = await ask();
  if (permission !== 'granted') return null;
  const cached = shared().manager.location;
  if (!fresh && cached && Date.now() - cached.timestamp.getTime() <= MAX_AGE_MS) return toLatLng(cached);
  const fix = await freshFix();
  return fix ? toLatLng(fix) : null;
}

export function currentLocation(options?: { fresh?: boolean }): Promise<LatLng | null> {
  // Two refreshes (sign-in and coming to the front) can arrive together; ask the system once.
  const fresh = options?.fresh === true;
  let request = pending.get(fresh);
  if (!request) {
    request = locate(fresh)
      .catch(() => null)
      .finally(() => pending.delete(fresh));
    pending.set(fresh, request);
  }
  return request;
}
