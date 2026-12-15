/**
 * The social client's `Platform` for the browser: the site's session cookie, `fetch` (and `XMLHttpRequest` for
 * uploads, the only browser API that reports upload progress), storage, file picking, image
 * shrinking on a canvas, web push through the service worker, and page visibility as app state.
 */

import type { HttpRequest, HttpResponse, LocationPermission, MultipartBody, PickedFile, Platform } from '@dogpark/client';
import type { LatLng } from '@dogpark/shared';
import { unsubscribeThisBrowser } from '#lib/components/site/sign-out.ts';

// ----- Files ------------------------------------------------------------------------------------

/** The browser `Blob` behind a picked file, so uploads send it as is instead of copying its bytes. */
const blobs = new WeakMap<PickedFile, Blob>();

export function pickedFromFile(file: File | Blob, name = file instanceof File ? file.name : 'file'): PickedFile {
  const picked: PickedFile = {
    name,
    type: file.type,
    size: file.size,
    bytes: async () => new Uint8Array(await file.arrayBuffer()),
  };
  blobs.set(picked, file);
  return picked;
}

async function blobOf(file: PickedFile): Promise<Blob> {
  const blob = blobs.get(file);
  if (blob) return blob;
  return new Blob([(await file.bytes()) as Uint8Array<ArrayBuffer>], { type: file.type });
}

function pickFiles(options: { accept: readonly string[]; multiple: boolean; source?: 'files' | 'photos' | 'camera' }): Promise<PickedFile[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = options.accept.join(',');
    input.multiple = options.multiple;
    if (options.source === 'camera') input.capture = 'environment';
    input.style.display = 'none';
    let settled = false;
    const finish = (files: PickedFile[]) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => finish([...(input.files ?? [])].map((f) => pickedFromFile(f))));
    input.addEventListener('cancel', () => finish([]));
    document.body.append(input);
    input.click();
  });
}

/**
 * Re-encodes an image on a canvas, stepping quality and then size down until it fits. WebP, at
 * about half a JPEG's size; a browser that cannot write it (Safari) answers with a PNG instead, and
 * then it is a JPEG on white, since a JPEG cannot be see-through.
 */
async function shrinkImage(file: PickedFile, options: { maxBytes: number; maxDimension: number }): Promise<PickedFile & { width: number; height: number }> {
  const bitmap = await createImageBitmap(await blobOf(file)).catch(() => {
    throw new Error(`${file.name} could not be read as an image.`);
  });
  try {
    let scale = Math.min(1, options.maxDimension / Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 8; attempt++) {
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('This browser cannot resize images.');
      ctx.drawImage(bitmap, 0, 0, width, height);
      const encode = (type: string, quality: number) => new Promise<Blob | null>((r) => canvas.toBlob(r, type, quality));
      for (const quality of [0.8, 0.65, 0.5]) {
        let blob = await encode('image/webp', quality);
        if (blob?.type !== 'image/webp') {
          ctx.globalCompositeOperation = 'destination-over';
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, width, height);
          blob = await encode('image/jpeg', quality);
        }
        if (blob && blob.size <= options.maxBytes) {
          const name = file.name.replace(/\.[^.]+$/, '') + (blob.type === 'image/webp' ? '.webp' : '.jpg');
          return { ...pickedFromFile(blob, name), width, height };
        }
      }
      scale *= 0.75;
    }
    throw new Error(`${file.name} could not be made small enough to send.`);
  } finally {
    bitmap.close();
  }
}

// ----- HTTP -------------------------------------------------------------------------------------

function responseFrom(status: number, headers: (name: string) => string | null, body: () => Promise<ArrayBuffer>): HttpResponse {
  let cached: Promise<ArrayBuffer> | null = null;
  const read = () => (cached ??= body());
  return {
    status,
    header: headers,
    text: async () => new TextDecoder().decode(await read()),
    bytes: async () => new Uint8Array(await read()),
  };
}

async function viaFetch(request: HttpRequest): Promise<HttpResponse> {
  const controller = new AbortController();
  request.cancel?.onCancel(() => controller.abort());
  const body = typeof request.body === 'string' ? request.body : request.body instanceof Uint8Array ? (request.body as Uint8Array<ArrayBuffer>) : undefined;
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body,
    // The API is this site's origin; its session cookie is all that says who is asking.
    credentials: 'same-origin',
    signal: controller.signal,
  });
  const buffer = response.arrayBuffer();
  // A body nobody reads must not surface as an unhandled rejection.
  buffer.catch(() => {});
  return responseFrom(response.status, (name) => response.headers.get(name), () => buffer);
}

/** Uploads go through XMLHttpRequest: `fetch` cannot report how much of a request body has been sent. */
async function viaXhr(request: HttpRequest, body: MultipartBody | Uint8Array): Promise<HttpResponse> {
  let payload: XMLHttpRequestBodyInit;
  if (body instanceof Uint8Array) {
    payload = new Blob([body as Uint8Array<ArrayBuffer>]);
  } else {
    const form = new FormData();
    for (const [k, v] of Object.entries(body.fields)) form.append(k, v);
    form.append(body.file.field, await blobOf(body.file.file), body.file.file.name);
    payload = form;
  }
  return new Promise<HttpResponse>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(request.method, request.url);
    xhr.responseType = 'arraybuffer';
    for (const [k, v] of Object.entries(request.headers)) xhr.setRequestHeader(k, v);
    if (request.onUploadProgress) {
      const report = request.onUploadProgress;
      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable) report(e.loaded, e.total);
      });
    }
    xhr.addEventListener('load', () => {
      const buffer = xhr.response instanceof ArrayBuffer ? xhr.response : new ArrayBuffer(0);
      resolve(responseFrom(xhr.status, (name) => xhr.getResponseHeader(name), () => Promise.resolve(buffer)));
    });
    xhr.addEventListener('error', () => reject(new Error('Network error')));
    xhr.addEventListener('abort', () => reject(new Error('Aborted')));
    request.cancel?.onCancel(() => xhr.abort());
    xhr.send(payload);
  });
}

function http(request: HttpRequest): Promise<HttpResponse> {
  if (request.cancel?.cancelled) return Promise.reject(new Error('Aborted'));
  const body = request.body;
  // Multipart bodies, and raw bytes whose progress someone watches, are uploads.
  if (body !== undefined && typeof body !== 'string' && (!(body instanceof Uint8Array) || request.onUploadProgress)) return viaXhr(request, body);
  return viaFetch(request);
}

// ----- Storage ----------------------------------------------------------------------------------

/** `localStorage`, which can be missing or throw (private windows, blocked site data). */
const plainStorage: Platform['storage'] = {
  async get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  async set(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Nothing stored is essential; the app works without it.
    }
  },
  async remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      // As above.
    }
  },
};

/**
 * Secrets (the encrypted-chat private key). A browser has nothing stronger than its own storage:
 * no keychain an app can reach. The best it offers is IndexedDB holding each value encrypted with
 * a non-extractable AES-GCM key that lives in the same database, so a script or extension that
 * copies storage gets ciphertext and a key it cannot export. Code running in this origin can still
 * use the key, which is why the recovery passphrase, not this store, is what protects the backup.
 * Where IndexedDB is unavailable, secrets are kept in memory only and are gone on reload, so the
 * person unlocks again rather than having the key written somewhere weaker.
 */
function secureStorage(): Platform['secureStorage'] {
  const DB = 'dogpark-secure';
  const STORE = 'kv';
  const memory = new Map<string, string>();
  let ready: Promise<{ db: IDBDatabase; key: CryptoKey } | null> | null = null;

  const request = <T>(req: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

  const open = () =>
    (ready ??= (async () => {
      try {
        const req = indexedDB.open(DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        const db = await request(req);
        const tx = db.transaction(STORE, 'readonly');
        let key: unknown = await request(tx.objectStore(STORE).get('__key'));
        // A key that is not a usable CryptoKey (a copied or restored profile) can open nothing stored
        // under it, so the store starts over and the person unlocks with their passphrase.
        if (!(key instanceof CryptoKey)) {
          key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
          const reset = db.transaction(STORE, 'readwrite').objectStore(STORE);
          reset.clear();
          await request(reset.put(key, '__key'));
        }
        return { db, key: key as CryptoKey };
      } catch {
        return null;
      }
    })());

  return {
    async get(name) {
      const store = await open();
      if (!store) return memory.get(name) ?? null;
      const sealed = (await request(store.db.transaction(STORE, 'readonly').objectStore(STORE).get(name))) as { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer } | undefined;
      if (!sealed) return null;
      try {
        return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.iv }, store.key, sealed.data));
      } catch {
        return null;
      }
    },
    async set(name, value) {
      const store = await open();
      if (!store) {
        memory.set(name, value);
        return;
      }
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, store.key, new TextEncoder().encode(value));
      await request(store.db.transaction(STORE, 'readwrite').objectStore(STORE).put({ iv, data }, name));
    },
    async remove(name) {
      memory.delete(name);
      const store = await open();
      if (store) await request(store.db.transaction(STORE, 'readwrite').objectStore(STORE).delete(name));
    },
  };
}

// ----- Push -------------------------------------------------------------------------------------

/**
 * The site's service worker, which shows pushes. SvelteKit registers it on every page load (in a
 * production build); this only finds it, so there is never a second worker. Null when there is
 * none yet (a development server, or a browser without service workers).
 */
export async function serviceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration('/')) ?? null;
}

function base64UrlBytes(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registerPush({ vapidPublicKey }: { vapidPublicKey: string }): Promise<string | null> {
  if (!vapidPublicKey || typeof Notification === 'undefined' || !('PushManager' in window)) return null;
  const registration = await serviceWorker();
  if (!registration) return null;
  if ((await Notification.requestPermission()) !== 'granted') return null;
  await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  const subscription = existing ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlBytes(vapidPublicKey) }));
  return JSON.stringify(subscription.toJSON());
}

/** Ends this browser's push subscription for the site, as the site's own sign-out forms do. */
function unregisterPush(): Promise<void> {
  return unsubscribeThisBrowser();
}

// ----- Location ---------------------------------------------------------------------------------

/** Geolocation needs a secure context; without one the browser refuses every request. */
function geolocationAvailable(): boolean {
  return typeof navigator !== 'undefined' && 'geolocation' in navigator && (typeof isSecureContext === 'undefined' || isSecureContext);
}

async function locationPermission(): Promise<LocationPermission> {
  if (!geolocationAvailable()) return 'unsupported';
  // Safari before 16 and some embedded browsers have no Permissions API; asking is the only way to tell.
  if (!navigator.permissions?.query) return 'prompt';
  try {
    const status = await navigator.permissions.query({ name: 'geolocation' });
    return status.state;
  } catch {
    return 'prompt';
  }
}

/**
 * One fix, or null when refused or none arrives in time. A fix a few minutes old is good enough
 * for the refresh when the app opens; `fresh` (the person tapped "Update") refuses the cached one,
 * which is otherwise what the browser hands back to someone who has just moved.
 */
function currentLocation(options?: { fresh?: boolean }): Promise<LatLng | null> {
  if (!geolocationAvailable()) return Promise.resolve(null);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({ latitude: position.coords.latitude, longitude: position.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: options?.fresh ? 0 : 5 * 60_000 },
    );
  });
}

// ----- The platform -----------------------------------------------------------------------------

export function browserPlatform(): Platform {
  return {
    pushPlatform: 'web',
    storage: plainStorage,
    secureStorage: secureStorage(),
    http,
    openExternal(url) {
      window.open(url, '_blank', 'noopener,noreferrer');
    },
    pickFiles,
    shrinkImage,
    registerPush,
    unregisterPush,
    onAppState(listener) {
      const onChange = () => listener(document.visibilityState === 'visible' ? 'foreground' : 'background');
      document.addEventListener('visibilitychange', onChange);
      return () => document.removeEventListener('visibilitychange', onChange);
    },
    location: { permission: locationPermission, current: currentLocation },
  };
}

