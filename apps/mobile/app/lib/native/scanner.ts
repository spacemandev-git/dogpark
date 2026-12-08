/**
 * Camera QR scanning for event check-in: the ML Kit camera view, registered as the `mlkitView`
 * element for svelte-native. `ScannerView.svelte` wraps it with permission handling and a frame.
 */

import { registerNativeViewElement } from '@nativescript-community/svelte-native/dom';

let registered = false;

export function registerScanner(): void {
  if (registered) return;
  registered = true;
  registerNativeViewElement('mlkitView', () => require('@nativescript/mlkit-core').MLKitView);
}

/** The text of the first QR code in an ML Kit detection event, if any. */
export function firstQrValue(data: unknown): string | null {
  const list = Array.isArray(data) ? data : data ? [data] : [];
  for (const item of list as { rawValue?: unknown; displayValue?: unknown }[]) {
    const value = typeof item?.rawValue === 'string' ? item.rawValue : typeof item?.displayValue === 'string' ? item.displayValue : null;
    if (value) return value;
  }
  return null;
}
