/** Android sign-in browser: a Custom Tab. The callback arrives as a `dogpark://auth` intent. */

import { Application } from '@nativescript/core';

export class AuthCancelled extends Error {
  constructor() {
    super('Sign-in was cancelled.');
  }
}

let pending: { scheme: string; resolve: (url: string) => void; reject: (e: Error) => void; offResume: () => void } | null = null;

export function completeAuthSession(url: string): boolean {
  if (!pending || !url.startsWith(`${pending.scheme}://auth`)) return false;
  const { resolve, offResume } = pending;
  pending = null;
  offResume();
  resolve(url);
  return true;
}

export function openAuthSession(url: string, callbackScheme: string): Promise<string> {
  pending?.reject(new AuthCancelled());
  return new Promise((resolve, reject) => {
    const activity = Application.android.foregroundActivity ?? Application.android.startActivity;
    if (!activity) return reject(new Error('The app is not ready to open the sign-in page.'));
    // Coming back to the app without the callback means the person closed the tab.
    const onResume = () => {
      setTimeout(() => {
        if (pending?.resolve === resolve) {
          pending = null;
          Application.off(Application.resumeEvent, onResume);
          reject(new AuthCancelled());
        }
      }, 1500);
    };
    pending = { scheme: callbackScheme, resolve, reject, offResume: () => Application.off(Application.resumeEvent, onResume) };
    setTimeout(() => Application.on(Application.resumeEvent, onResume), 500);
    const intent = new androidx.browser.customtabs.CustomTabsIntent.Builder().setShowTitle(true).build();
    intent.launchUrl(activity, android.net.Uri.parse(url));
  });
}
