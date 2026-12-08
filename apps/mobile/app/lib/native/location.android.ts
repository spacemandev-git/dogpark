/**
 * Where the phone is, on Android, for groups with a posting area. Uses the platform's
 * LocationManager rather than Google Play services: 100 metres is all a posting area needs, and
 * the "approximate" permission is enough for it, so someone who chose approximate is never asked
 * again (the Play services plugin re-asks for precise each time).
 */

import { Application, Utils } from '@nativescript/core';
import type { LatLng } from '@dogpark/shared';
import type { LocationPermission } from '@dogpark/client-core';
import { kv } from './kv.ts';

/** Set once the system dialog has been shown, so a later refusal can be told from "never asked". */
const ASKED_KEY = 'location.asked';
const MAX_AGE_MS = 5 * 60_000;
const FIX_TIMEOUT_MS = 15_000;
const REQUEST_CODE = 7312;

const COARSE = android.Manifest.permission.ACCESS_COARSE_LOCATION;
const FINE = android.Manifest.permission.ACCESS_FINE_LOCATION;

function context(): android.content.Context {
  return Utils.android.getApplicationContext();
}

function activity(): androidx.appcompat.app.AppCompatActivity | undefined {
  return Application.android.foregroundActivity ?? Application.android.startActivity;
}

function granted(): boolean {
  const ok = android.content.pm.PackageManager.PERMISSION_GRANTED;
  const ctx = context();
  return androidx.core.content.ContextCompat.checkSelfPermission(ctx, COARSE) === ok || androidx.core.content.ContextCompat.checkSelfPermission(ctx, FINE) === ok;
}

export function locationPermission(): Promise<LocationPermission> {
  if (granted()) return Promise.resolve('granted');
  if (!kv.get(ASKED_KEY)) return Promise.resolve('prompt');
  // After a first refusal Android shows the dialog once more and says so with the rationale flag;
  // after the second it never shows it again, and only the app's settings can change it.
  const a = activity();
  if (a && androidx.core.app.ActivityCompat.shouldShowRequestPermissionRationale(a, COARSE)) return Promise.resolve('prompt');
  return Promise.resolve('denied');
}

function requestPermission(): Promise<boolean> {
  return new Promise((resolve) => {
    const a = activity();
    if (!a) return resolve(false);
    kv.set(ASKED_KEY, '1');
    const handler = (args: { requestCode: number; grantResults: androidNative.Array<number> }) => {
      if (args.requestCode !== REQUEST_CODE) return;
      Application.android.off(Application.android.activityRequestPermissionsEvent, handler);
      resolve(granted());
    };
    Application.android.on(Application.android.activityRequestPermissionsEvent, handler);
    // Both, so Android 12+ offers the choice between precise and approximate.
    const perms = Array.create(java.lang.String, 2);
    perms[0] = COARSE;
    perms[1] = FINE;
    androidx.core.app.ActivityCompat.requestPermissions(a, perms, REQUEST_CODE);
  });
}

function manager(): android.location.LocationManager {
  return context().getSystemService(android.content.Context.LOCATION_SERVICE) as android.location.LocationManager;
}

function toLatLng(fix: android.location.Location): LatLng {
  return { latitude: fix.getLatitude(), longitude: fix.getLongitude() };
}

/** The newest fix any enabled provider already holds. */
function lastKnown(lm: android.location.LocationManager): android.location.Location | null {
  let best: android.location.Location | null = null;
  const providers = lm.getProviders(true);
  for (let i = 0; i < providers.size(); i++) {
    try {
      const fix = lm.getLastKnownLocation(providers.get(i) as string);
      if (fix && (!best || fix.getTime() > best.getTime())) best = fix;
    } catch {
      // A provider that refuses (permission narrowed meanwhile) just has nothing to offer.
    }
  }
  return best;
}

/** The provider to ask for a fresh fix: fused when there is one, else network, else GPS. */
function provider(lm: android.location.LocationManager): string | null {
  const names = [android.os.Build.VERSION.SDK_INT >= 31 ? 'fused' : null, 'network', 'gps'];
  for (const name of names) {
    if (name && lm.isProviderEnabled(name)) return name;
  }
  return null;
}

function freshFix(lm: android.location.LocationManager, name: string): Promise<android.location.Location | null> {
  return new Promise((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (fix: android.location.Location | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(fix);
    };
    // Usually the one-fix form; Android 12 and later may hand over a batch instead.
    function onLocationChanged(fix: android.location.Location): void;
    function onLocationChanged(fixes: java.util.List<android.location.Location>): void;
    function onLocationChanged(arg: android.location.Location | java.util.List<android.location.Location>): void {
      if (arg instanceof android.location.Location) return finish(arg);
      const list = arg as java.util.List<android.location.Location>;
      finish(list.size() > 0 ? list.get(list.size() - 1) : null);
    }
    // requestSingleUpdate is deprecated from Android 11 in favour of getCurrentLocation, which
    // takes a java.util.function.Consumer the typings do not have; it still works on every version.
    const listener = new android.location.LocationListener({
      onLocationChanged,
      onProviderDisabled: () => finish(null),
      onProviderEnabled: () => {},
      onStatusChanged: () => {},
      onFlushComplete: () => {},
    });
    timer = setTimeout(() => {
      lm.removeUpdates(listener);
      finish(null);
    }, FIX_TIMEOUT_MS);
    try {
      lm.requestSingleUpdate(name, listener, android.os.Looper.getMainLooper());
    } catch {
      finish(null);
    }
  });
}

/** One request at a time of each kind: a fresh ask must not be answered by a cached one. */
const pending = new Map<boolean, Promise<LatLng | null>>();

async function locate(fresh: boolean): Promise<LatLng | null> {
  if (!granted() && !(await requestPermission())) return null;
  const lm = manager();
  const cached = lastKnown(lm);
  if (!fresh && cached && Date.now() - cached.getTime() <= MAX_AGE_MS) return toLatLng(cached);
  const name = provider(lm);
  if (!name) return null;
  const fix = await freshFix(lm, name);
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
