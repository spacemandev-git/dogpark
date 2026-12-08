/**
 * Receives the URLs that open the app (custom scheme `dogpark://` and https links to dogpark.space)
 * on both platforms, at cold start and while running, and hands them to one listener.
 * Android: the launch intent and `activityNewIntent`. iOS: `application:openURL:options:` and
 * universal links through `application:continueUserActivity:restorationHandler:`.
 */

import { Application, type AndroidActivityNewIntentEventData } from '@nativescript/core';

type Listener = (url: string) => void;
const listeners = new Set<Listener>();
const pending: string[] = [];
let installed = false;

function deliver(url: string | null | undefined) {
  if (!url) return;
  if (listeners.size === 0) pending.push(url);
  else for (const l of listeners) l(url);
}

function install() {
  if (installed) return;
  installed = true;
  if (__ANDROID__) {
    const fromIntent = (intent: android.content.Intent | null | undefined) => {
      const data = intent?.getData();
      if (intent && data && intent.getAction() === android.content.Intent.ACTION_VIEW) {
        deliver(data.toString());
        // Consume it so a configuration change does not deliver it twice.
        intent.setData(null);
      }
    };
    Application.android.on(Application.android.activityNewIntentEvent, (args: AndroidActivityNewIntentEventData) => fromIntent(args.intent));
    Application.on(Application.launchEvent, () => fromIntent(Application.android.startActivity?.getIntent()));
    if (Application.android.startActivity) fromIntent(Application.android.startActivity.getIntent());
  }
  if (__IOS__) {
    Application.ios.addDelegateHandler('applicationOpenURLOptions', (_app: UIApplication, url: NSURL) => {
      deliver(url.absoluteString);
      return true;
    });
    Application.ios.addDelegateHandler(
      'applicationContinueUserActivityRestorationHandler',
      (_app: UIApplication, activity: NSUserActivity) => {
        if (activity.activityType === NSUserActivityTypeBrowsingWeb && activity.webpageURL) {
          deliver(activity.webpageURL.absoluteString);
          return true;
        }
        return false;
      },
    );
  }
}

/** Listens for app URLs. URLs that arrived before the first listener are delivered to it at once. */
export function onAppUrl(listener: Listener): () => void {
  install();
  listeners.add(listener);
  for (const url of pending.splice(0)) listener(url);
  return () => listeners.delete(listener);
}

/** Must run before `Application.run` so iOS delegate handlers are registered in time. */
export function installAppLinks(): void {
  install();
}
