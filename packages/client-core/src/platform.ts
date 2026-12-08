/**
 * Everything client-core needs from the runtime it runs in. The web app and the mobile app each
 * implement this once; nothing else in this package touches a DOM, Node, Bun or NativeScript API.
 */

import type { LatLng, PushPlatform } from '@dogpark/shared';

/** How the API knows who is calling. */
export type AuthMode =
  /** Web: an `HttpOnly` session cookie the browser sends itself. */
  | 'cookie'
  /** Mobile: a bearer token from `POST /api/auth/exchange`, kept in secure storage. */
  | 'bearer';

/** A file the person picked, or bytes the app made (a shrunk image, a ciphertext). */
export interface PickedFile {
  name: string;
  /** MIME type. Empty when the platform could not tell. */
  type: string;
  /** Size in bytes. */
  size: number;
  /** Reads the whole file. Called at most once per upload. */
  bytes(): Promise<Uint8Array>;
}

export interface HttpRequest {
  method: string;
  /** Absolute URL. */
  url: string;
  headers: Record<string, string>;
  body?: string | Uint8Array | MultipartBody;
  /** Web: `include` to send the session cookie. Bearer mode always passes `omit`. */
  credentials: 'include' | 'omit';
  /** Called as the request body goes out. Only uploads pass it; a platform may call it rarely or never. */
  onUploadProgress?: (sent: number, total: number) => void;
  /** Aborts the request; the returned promise then rejects. */
  cancel?: CancelToken;
}

/** Lets the caller abort a request. The platform calls `onCancel` once and aborts when it fires. */
export interface CancelToken {
  readonly cancelled: boolean;
  onCancel(listener: () => void): void;
}

/** A `multipart/form-data` body. The platform builds the wire format (web: `FormData`). */
export interface MultipartBody {
  kind: 'multipart';
  fields: Record<string, string>;
  file: { field: string; file: PickedFile };
}

export interface HttpResponse {
  status: number;
  header(name: string): string | null;
  text(): Promise<string>;
  bytes(): Promise<Uint8Array>;
}

export interface Platform {
  auth: AuthMode;
  /** Which push service this platform's device tokens belong to. */
  pushPlatform: PushPlatform;

  /** Plain persistent key-value storage for non-secret values (web: `localStorage`). */
  storage: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    remove(key: string): Promise<void>;
  };

  /**
   * Storage for secrets: the encrypted-chat private key and, on mobile, the session token.
   * Mobile: Keychain / Keystore. Web: the best the browser offers (IndexedDB holding values
   * wrapped by a non-extractable WebCrypto key is the recommended choice).
   */
  secureStorage: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    remove(key: string): Promise<void>;
  };

  /** One HTTP request. Must resolve for every HTTP status (4xx and 5xx included); reject only on network failure or abort. */
  http(request: HttpRequest): Promise<HttpResponse>;

  /**
   * Sends the person to the sign-in page at `url`.
   * Web: navigates the whole page there and never resolves (the API redirects back with a cookie).
   * Mobile: opens an in-app browser and resolves with the `dogpark://auth?code=…` URL it was
   * redirected to, or null if the person closed it.
   */
  openAuth(url: string): Promise<string | null>;

  /** Opens a link outside the app (system browser). */
  openExternal(url: string): void;

  /** Lets the person pick files. `accept` is a list of MIME types or patterns such as `image/*`. */
  pickFiles(options: { accept: readonly string[]; multiple: boolean; source?: 'files' | 'photos' | 'camera' }): Promise<PickedFile[]>;

  /**
   * Re-encodes an image on the device so it is at most `maxBytes` and its longest side at most
   * `maxDimension` pixels, as JPEG or WebP. Used for encrypted chats, where the server cannot
   * compress, and for their thumbnails. Rejects if the image cannot be made small enough.
   */
  shrinkImage(file: PickedFile, options: { maxBytes: number; maxDimension: number }): Promise<PickedFile & { width: number; height: number }>;

  /**
   * Asks for permission and registers for push, resolving with the device token (web: the
   * serialized `PushSubscription`), or null if the person refused or push is unavailable.
   */
  registerPush(options: { vapidPublicKey: string }): Promise<string | null>;

  /** A WebSocket constructor for the realtime client, on runtimes without a global one. */
  WebSocket?: unknown;

  /** App lifecycle. Returns an unsubscribe function. Web may map this to `visibilitychange`. */
  onAppState(listener: (state: 'foreground' | 'background') => void): () => void;

  /**
   * Where the device is. Groups with a posting area check the last location the person shared.
   * `permission` never prompts; `current` may (the browser's or the system's dialog) and resolves
   * with null when the person refuses, location is off, or no fix arrives in reasonable time.
   * Without `fresh` a fix a few minutes old will do (the refresh when the app opens). With it the
   * device must find where it is now: the person tapped "Update my location" because they moved,
   * and a browser hands back its cached fix otherwise.
   */
  location: {
    permission(): Promise<LocationPermission>;
    current(options?: { fresh?: boolean }): Promise<LatLng | null>;
  };
}

/** `prompt`: not asked yet, so `current` would ask. `unsupported`: this device cannot tell. */
export type LocationPermission = 'granted' | 'denied' | 'prompt' | 'unsupported';
