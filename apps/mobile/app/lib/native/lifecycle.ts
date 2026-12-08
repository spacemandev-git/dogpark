/** App foreground and background events, for pausing the realtime connection and refreshing tokens. */

import { Application } from '@nativescript/core';

export type AppState = 'foreground' | 'background';

export function onAppState(listener: (state: AppState) => void): () => void {
  const resume = () => listener('foreground');
  const suspend = () => listener('background');
  Application.on(Application.resumeEvent, resume);
  Application.on(Application.suspendEvent, suspend);
  return () => {
    Application.off(Application.resumeEvent, resume);
    Application.off(Application.suspendEvent, suspend);
  };
}

export function isForeground(): boolean {
  return !Application.inBackground;
}
