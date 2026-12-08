/**
 * An attachment that hands a component the NativeScript view behind an element (svelte-native's
 * element nodes wrap it as `nativeView`), and clears it when the element goes away.
 */
import type { View } from '@nativescript/core';

export function nativeRef<T extends View>(set: (view: T | undefined) => void) {
  return (node: unknown) => {
    set((node as { nativeView?: T }).nativeView);
    return () => set(undefined);
  };
}
