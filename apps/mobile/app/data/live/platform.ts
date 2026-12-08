/**
 * The NativeScript implementation of client-core's `Platform`: bearer-token auth, Keychain/Keystore
 * secure storage, native HTTP, the system sign-in browser, file pickers, on-device image shrinking,
 * push registration, the WebSocket polyfill, app lifecycle and the device's location. Built on the modules in
 * `lib/native`; nothing else in the app talks to client-core's platform seam.
 */

import { File, knownFolders, path as fsPath } from '@nativescript/core';
import type { PickedFile as CoreFile, Platform } from '@dogpark/client-core';
import type { PickedFile } from '../types.ts';
import { kv } from '../../lib/native/kv.ts';
import { secureStorage } from '../../lib/native/secure-storage';
import { httpRequest } from '../../lib/native/http';
import { AuthCancelled, openAuthSession } from '../../lib/native/auth-browser';
import { openExternal } from '../../lib/native/open-url.ts';
import { pickFiles, pickMedia, takePhoto } from '../../lib/native/files.ts';
import { resizeImage } from '../../lib/native/image-resize.ts';
import { currentPushToken, requestPushPermission } from '../../lib/native/push.ts';
import { WebSocketImpl } from '../../lib/native/websocket.ts';
import { onAppState } from '../../lib/native/lifecycle.ts';
import { toJavaBytes, toNSData } from '../../lib/native/bytes.ts';
import { currentLocation, locationPermission } from '../../lib/native/location';

/** A client-core file that remembers where the app's own copy is, so images can be shrunk from disk. */
export type PathFile = CoreFile & { path?: string };

/** The app's picked file, as client-core takes it. */
export function toCoreFile(file: PickedFile): PathFile {
  return {
    name: file.name,
    type: file.mime,
    size: file.size,
    bytes: () => Promise.resolve(file.bytes),
    ...(file.previewPath ? { path: file.previewPath } : {}),
  };
}

function writeTemp(bytes: Uint8Array, name: string): string {
  const out = fsPath.join(knownFolders.temp().path, `${Date.now()}-${Math.floor(Math.random() * 1e6)}-${name.replace(/[^\w.-]+/g, '_')}`);
  const file = File.fromPath(out);
  file.writeSync(__ANDROID__ ? toJavaBytes(bytes) : toNSData(bytes));
  return out;
}

/**
 * Shrinks an image until it is at most `maxBytes` and its longest side at most `maxDimension`, as
 * JPEG (which also drops EXIF, location included). Used for photos in encrypted chats, which the
 * server cannot compress, and for their thumbnails.
 */
async function shrinkImage(file: CoreFile, options: { maxBytes: number; maxDimension: number }): Promise<CoreFile & { width: number; height: number }> {
  const source = (file as PathFile).path ?? writeTemp(await file.bytes(), file.name || 'image');
  let side = options.maxDimension;
  let quality = 85;
  for (;;) {
    const result = await resizeImage(source, side, quality);
    if (result.bytes.length <= options.maxBytes) {
      const name = (file.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg';
      return {
        name,
        type: 'image/jpeg',
        size: result.bytes.length,
        bytes: () => Promise.resolve(result.bytes),
        path: result.path,
        width: result.width,
        height: result.height,
      } as PathFile & { width: number; height: number };
    }
    if (side <= 160 && quality <= 50) throw new Error('This photo is too large to send, even after shrinking it.');
    side = Math.max(160, Math.round(side * 0.75));
    quality = Math.max(50, quality - 10);
  }
}

export const nativeClientPlatform: Platform = {
  auth: 'bearer',
  pushPlatform: __IOS__ ? 'ios' : 'android',
  storage: {
    get: (key) => Promise.resolve(kv.get(key)),
    set: (key, value) => Promise.resolve(kv.set(key, value)),
    remove: (key) => Promise.resolve(kv.remove(key)),
  },
  secureStorage,
  http: httpRequest,
  async openAuth(url) {
    try {
      return await openAuthSession(url, 'dogpark');
    } catch (error) {
      if (error instanceof AuthCancelled) return null;
      throw error;
    }
  },
  openExternal(url) {
    openExternal(url);
  },
  async pickFiles(options) {
    const max = options.multiple ? 10 : 1;
    let picked: PickedFile[];
    if (options.source === 'camera') {
      const photo = await takePhoto();
      picked = photo ? [photo] : [];
    } else if (options.source === 'photos') picked = await pickMedia(max);
    else picked = await pickFiles(options.multiple);
    return picked.map(toCoreFile);
  },
  shrinkImage,
  async registerPush() {
    if ((await requestPushPermission()) !== 'granted') return null;
    return currentPushToken();
  },
  WebSocket: WebSocketImpl,
  onAppState,
  location: { permission: locationPermission, current: currentLocation },
};
