/**
 * Push notifications through Firebase Cloud Messaging (APNs through FCM on iOS).
 *
 * Firebase needs the owner's `google-services.json` / `GoogleService-Info.plist`. Builds without them
 * still run: `pushAvailable()` is false and every call here is a no-op answering 'unavailable'.
 * The permission prompt covers Android 13+'s POST_NOTIFICATIONS and iOS's alert/badge/sound.
 */

import { Utils } from '@nativescript/core';
import type { PushData } from '../links.ts';
import type { PushPermission } from '../../data/types.ts';

type Messaging = import('@nativescript/firebase-messaging').Messaging;
type RemoteMessage = import('@nativescript/firebase-messaging').RemoteMessage;

export interface PushHandlers {
  /** A new or refreshed device token, to send to `POST /api/push/devices`. */
  onToken(token: string, platform: 'ios' | 'android'): void;
  /** A notification arrived while the app was open. Shown in-app, not by the system. */
  onForeground(title: string, body: string, data: PushData): void;
  /** The person tapped a notification (cold start included). */
  onTap(data: PushData): void;
}

let messaging: Messaging | null = null;

export function pushAvailable(): boolean {
  if (__ANDROID__) {
    const context = Utils.android.getApplicationContext();
    return context.getResources().getIdentifier('google_app_id', 'string', context.getPackageName()) !== 0;
  }
  if (__IOS__) return !!NSBundle.mainBundle.pathForResourceOfType('GoogleService-Info', 'plist');
  return false;
}

function dataOf(message: RemoteMessage): PushData {
  const d = message.data ?? {};
  const url = d.url;
  return typeof url === 'string' ? { url } : {};
}

/** Starts Firebase and wires handlers. Safe to call when Firebase is not configured. */
export async function initPush(handlers: PushHandlers): Promise<boolean> {
  if (!pushAvailable()) return false;
  const { firebase } = await import('@nativescript/firebase-core');
  await import('@nativescript/firebase-messaging');
  await firebase().initializeApp();
  messaging = firebase().messaging();
  messaging.showNotificationsWhenInForeground = false;
  const platform = __IOS__ ? 'ios' : 'android';
  messaging.onToken((token) => handlers.onToken(token, platform));
  messaging.onMessage((m) => handlers.onForeground(m.notification?.title ?? 'Dog Park', m.notification?.body ?? '', dataOf(m)));
  messaging.onNotificationTap((m) => handlers.onTap(dataOf(m)));
  return true;
}

function toPermission(status: number): PushPermission {
  // AuthorizationStatus: 0 not determined, 1 denied, 2 authorized, 3 provisional, 4 ephemeral.
  if (status === 2 || status === 3 || status === 4) return 'granted';
  if (status === 1) return 'denied';
  return 'undetermined';
}

export async function pushPermission(): Promise<PushPermission> {
  if (!messaging) return 'unavailable';
  return toPermission(await messaging.hasPermission());
}

/** Shows the system prompt (once; later calls answer the stored decision) and registers for a token. */
export async function requestPushPermission(): Promise<PushPermission> {
  if (!messaging) return 'unavailable';
  const status = toPermission(await messaging.requestPermission({ ios: { alert: true, badge: true, sound: true } }));
  if (status === 'granted') {
    await messaging.registerDeviceForRemoteMessages();
  }
  return status;
}

export async function currentPushToken(): Promise<string | null> {
  if (!messaging) return null;
  try {
    return await messaging.getToken();
  } catch {
    return null;
  }
}

/** On sign-out: stop this device receiving the person's notifications. */
export async function deletePushToken(): Promise<void> {
  if (messaging) await messaging.deleteToken();
}
