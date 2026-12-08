/**
 * What the app says when it could not read the phone's location: refused (with a way to the
 * phone's settings, the only place a refusal can be undone) or simply not found. Shared by the
 * read-only notices, Settings, onboarding and the area picker so the words are the same everywhere.
 */

import { Dialogs } from '@nativescript/core';
import { confirm } from './dialogs.ts';

export const LOCATION_DENIED = 'Location is off for Dog Park. Turn it on in your phone’s settings, then try again.';
export const LOCATION_UNAVAILABLE = 'Your phone could not tell where it is. Check that location is turned on, then try again.';

export async function explainLocationFailure(result: 'denied' | 'unavailable', openSettings: () => void): Promise<void> {
  if (result === 'denied') {
    if (await confirm('Location is off', LOCATION_DENIED, 'Open Settings', 'Not now')) openSettings();
    return;
  }
  await Dialogs.alert({ title: 'Location not found', message: LOCATION_UNAVAILABLE, okButtonText: 'OK' });
}
