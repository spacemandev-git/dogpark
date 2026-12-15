/**
 * A `Platform` for tests: in-memory storage, HTTP answered by a handler function, the site's
 * session cookie as a value the device holds and the handler can set, and the platform services
 * (file picking, image shrinking, push) as controllable stubs.
 */

import type { LatLng } from '@dogpark/shared';
import type { HttpRequest, HttpResponse, LocationPermission, PickedFile, Platform } from '../platform.ts';

export interface FakeHttpReply {
  status?: number;
  body?: unknown;
  /** Raw bytes instead of a JSON body. */
  bytes?: Uint8Array;
  /** Replaces the device's session cookie, as `Set-Cookie` would; null clears it. */
  setCookie?: string | null;
}

/** What the handler sees: the request, plus the session cookie the device sent with it (as a browser would). */
export type FakeHttpRequest = HttpRequest & { path: string; query: Map<string, string>; json: unknown; cookie: string | null };
export type FakeHttpHandler = (request: FakeHttpRequest) => FakeHttpReply | Promise<FakeHttpReply>;

export interface FakePlatform extends Platform {
  /** Every request made, in order. */
  requests: (HttpRequest & { path: string })[];
  storageData: Map<string, string>;
  secureData: Map<string, string>;
  /** The site's session cookie this device holds, or null when it has none. */
  cookie: string | null;
  openedExternal: string[];
  /** Emits an app state change. */
  emitAppState(state: 'foreground' | 'background'): void;
  /** Fails the next N requests with a network error. */
  failNetwork(count: number): void;
  /** What `location.permission` answers. Starts at `prompt`, so nothing is sent unasked. */
  locationPermission: LocationPermission;
  /** What `location.current` resolves with. */
  position: LatLng | null;
  /** Whether each `location.current` call asked for a fresh fix, in order. */
  freshAsks: boolean[];
}

export function fakeFile(name: string, type: string, bytes: Uint8Array): PickedFile {
  return { name, type, size: bytes.length, bytes: () => Promise.resolve(bytes) };
}

function parseUrl(url: string): { path: string; query: Map<string, string> } {
  const match = /^[a-z]+:\/\/[^/]+(\/[^?#]*)?(?:\?([^#]*))?/.exec(url);
  const path = match?.[1] ?? '/';
  const query = new Map<string, string>();
  for (const part of (match?.[2] ?? '').split('&')) {
    if (!part) continue;
    const [k, v = ''] = part.split('=');
    query.set(decodeURIComponent(k!), decodeURIComponent(v));
  }
  return { path, query };
}

export function createFakePlatform(options: { handler: FakeHttpHandler; cookie?: string | null }): FakePlatform {
  const storageData = new Map<string, string>();
  const secureData = new Map<string, string>();
  const appListeners = new Set<(s: 'foreground' | 'background') => void>();
  let networkFailures = 0;
  const kv = (map: Map<string, string>) => ({
    get: (key: string) => Promise.resolve(map.get(key) ?? null),
    set: (key: string, value: string) => {
      map.set(key, value);
      return Promise.resolve();
    },
    remove: (key: string) => {
      map.delete(key);
      return Promise.resolve();
    },
  });
  const platform: FakePlatform = {
    pushPlatform: 'web',
    storage: kv(storageData),
    secureStorage: kv(secureData),
    requests: [],
    storageData,
    secureData,
    cookie: options.cookie ?? null,
    openedExternal: [],
    async http(request): Promise<HttpResponse> {
      const { path, query } = parseUrl(request.url);
      platform.requests.push({ ...request, path });
      if (networkFailures > 0) {
        networkFailures--;
        throw new Error('network down');
      }
      if (request.cancel?.cancelled) throw new Error('aborted');
      let json: unknown = undefined;
      if (typeof request.body === 'string') json = JSON.parse(request.body);
      if (request.body && typeof request.body === 'object' && 'kind' in request.body) {
        const total = request.body.file.file.size;
        request.onUploadProgress?.(Math.floor(total / 2), total);
        request.onUploadProgress?.(total, total);
      } else if (request.body instanceof Uint8Array) {
        request.onUploadProgress?.(request.body.length, request.body.length);
      }
      const reply = await options.handler({ ...request, path, query, json, cookie: platform.cookie });
      if (reply.setCookie !== undefined) platform.cookie = reply.setCookie;
      const status = reply.status ?? 200;
      const bytes = reply.bytes ?? new TextEncoder().encode(reply.body === undefined ? '' : JSON.stringify(reply.body, (_k, v: unknown) => (typeof v === 'bigint' ? Number(v) : v)));
      return {
        status,
        header: (name) => (name.toLowerCase() === 'content-type' ? (reply.bytes ? 'application/octet-stream' : 'application/json') : null),
        text: () => Promise.resolve(new TextDecoder().decode(bytes)),
        bytes: () => Promise.resolve(bytes),
      };
    },
    openExternal(url) {
      platform.openedExternal.push(url);
    },
    pickFiles: () => Promise.resolve([]),
    async shrinkImage(file, { maxBytes, maxDimension }) {
      // Pretends to re-encode: keeps the first `maxBytes` bytes and reports the capped dimensions.
      const bytes = (await file.bytes()).slice(0, Math.min(file.size, maxBytes));
      return { name: file.name.replace(/\.\w+$/, '.jpg'), type: 'image/jpeg', size: bytes.length, bytes: () => Promise.resolve(bytes), width: maxDimension, height: Math.round(maxDimension * 0.75) };
    },
    registerPush: () => Promise.resolve('device-token-1'),
    onAppState(listener) {
      appListeners.add(listener);
      return () => appListeners.delete(listener);
    },
    emitAppState(state) {
      for (const l of appListeners) l(state);
    },
    failNetwork(count) {
      networkFailures = count;
    },
    locationPermission: 'prompt',
    position: null,
    freshAsks: [],
    location: {
      permission: () => Promise.resolve(platform.locationPermission),
      current: (options) => {
        platform.freshAsks.push(options?.fresh === true);
        return Promise.resolve(platform.position);
      },
    },
  };
  return platform;
}
