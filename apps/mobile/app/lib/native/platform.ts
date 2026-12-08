/**
 * Every native capability the client needs, in one object. `@dogpark/client-core` defines a
 * `Platform` interface that each app implements; this is the mobile side of it. When client-core's
 * interface lands, adapt this object to it (names may differ; the capabilities are all here).
 */

import { Device } from '@nativescript/core';
import { kv } from './kv.ts';
import { secureStorage } from './secure-storage';
import { openAuthSession } from './auth-browser';
import { pickFiles, pickMedia, takePhoto } from './files.ts';
import { resizeImage, shrinkToFit } from './image-resize.ts';
import { currentPushToken, deletePushToken, pushPermission, requestPushPermission } from './push.ts';
import { openExternal } from './open-url.ts';
import { shareText } from './share.ts';
import { WebSocketImpl } from './websocket.ts';
import { onAppState } from './lifecycle.ts';
import { qrImage } from './qr-image.ts';

export const nativePlatform = {
  name: (__IOS__ ? 'ios' : 'android') as 'ios' | 'android',
  osVersion: Device.osVersion,
  /** Non-secret preferences. */
  storage: kv,
  /** Session token and the encrypted-chat private key. */
  secureStorage,
  /** Opens the API's `/auth/login` URL; resolves with the `dogpark://auth?code=…` callback. */
  signInBrowser: (url: string) => openAuthSession(url, 'dogpark'),
  pickMedia,
  takePhoto,
  pickFiles,
  resizeImage,
  shrinkToFit,
  push: { permission: pushPermission, request: requestPushPermission, token: currentPushToken, unregister: deletePushToken },
  openUrl: openExternal,
  share: shareText,
  WebSocket: WebSocketImpl,
  onAppState,
  qrImage,
  /** The runtime's own: SecureRandom on Android, SecRandomCopyBytes on iOS (@nativescript/core). */
  getRandomValues: <T extends ArrayBufferView>(array: T): T => crypto.getRandomValues(array as unknown as Uint8Array) as unknown as T,
};

export type NativePlatform = typeof nativePlatform;
