/**
 * Who is signed in, and the realtime connection that goes with them.
 *
 * There is one sign-in, the site's: the API knows the caller by the site's `HttpOnly` session
 * cookie, which the platform sends with every request. Signing in is navigating to
 * `/login?returnTo=…` (`signInUrl`); signing out is the site's `POST /logout` (or
 * `/logout/everywhere`). On load `init()` asks `GET /api/me`: a 401 means signed out, and a 403
 * `SocialConsentNeeded` / `SocialUnsupported` means signed in to the site but not able to use
 * groups yet (`blocked`). Any later 401 signs the person out locally, and any later one of those
 * 403s blocks them, closing the realtime connection either way.
 *
 * Once `me` is known, the session opens the realtime connection to the API's origin (the session
 * cookie authenticates it) and hands it to the hub.
 */

import { derived, writable, type Readable } from 'svelte/store';
import {
  RAW_PATHS,
  normalizePersonLocation,
  type LatLng,
  type MeResponse,
  type OnboardingRequest,
} from '@dogpark/shared';
import type { RealtimeClient, RealtimeOptions } from '@dogpark/index';
import { ApiClient, ApiClientError, isApiError, type BlockedReason, type ClientErrorCode } from './api.ts';
import type { RealtimeHub } from './live.ts';
import type { Platform } from './platform.ts';

export type SessionState =
  /** Still finding out (startup). */
  | { status: 'unknown' }
  | { status: 'signedOut' }
  /**
   * `GET /api/me` got no usable answer at startup (no network, or the social API is down), so who
   * is signed in is not known. Not signed out: sending the person to sign in would not help.
   * `message` says what failed, for the person. `init()` tries again.
   */
  | { status: 'unavailable'; message: string; code?: ClientErrorCode }
  /**
   * Signed in to the site, but the API refuses the social space: `consent` when the stored sign-in
   * has not granted the group permissions (signing in again through `signInUrl` asks for them),
   * `unsupported` when the person's account server refused them. `message` is the server's, for
   * the person.
   */
  | { status: 'blocked'; reason: BlockedReason; message: string }
  | { status: 'signedIn'; me: MeResponse };

export type ConnectRealtime = (options: RealtimeOptions) => RealtimeClient | Promise<RealtimeClient>;

/** How a session behaves when it is not the app's own, but a group's home elsewhere seen through it. */
export interface SessionOptions {
  /** Whether the device's location is sent without asking, when allowed. Never to another deployment. */
  shareLocation?: boolean;
  /** Replaces signing out on a 401: the app's own session decides that. */
  onUnauthorized?: () => void;
  /** Told as well when this session is blocked, so the app's own can be. */
  onBlocked?: (reason: BlockedReason, message: string) => void;
  /** Rewrites every JSON answer, as `ApiClientOptions.transform`. */
  transform?: (value: unknown) => unknown;
}

export class Session {
  private readonly state = writable<SessionState>({ status: 'unknown' });
  private realtimeFor = '';
  private signOutListeners = new Set<() => void>();
  private connecting: Promise<void> | null = null;
  private readonly stopWatchingSelf: () => void;
  private readonly stopWatchingApp: () => void;
  /** When this device last sent (or tried to send) its location without being asked. */
  private locationTriedAt = 0;
  private locating = false;

  readonly session: Readable<SessionState> = { subscribe: this.state.subscribe };
  /** The signed-in person, or null. */
  readonly me: Readable<MeResponse | null> = derived(this.state, (s) => (s.status === 'signedIn' ? s.me : null));
  readonly api: ApiClient;

  constructor(
    private readonly platform: Platform,
    apiBaseUrl: string,
    private readonly hub: RealtimeHub,
    private readonly connectRealtime: ConnectRealtime,
    private readonly options: SessionOptions = {},
  ) {
    this.api = new ApiClient({
      platform,
      baseUrl: apiBaseUrl,
      onUnauthorized: options.onUnauthorized ?? (() => void this.signedOutLocally()),
      onBlocked: (reason, message) => {
        this.blocked(reason, message);
        options.onBlocked?.(reason, message);
      },
      ...(options.transform ? { transform: options.transform } : {}),
    });
    // When the realtime connection stops counting this device as the person (they signed out
    // everywhere on another device), every view comes back empty, and their own profile row
    // going is the sign of it. Asking the API settles it, since the answer to a session that has
    // ended signs this device out (`onUnauthorized`); without this the app would sit on empty
    // lists until the person's next tap.
    let mine = false;
    this.stopWatchingSelf = hub.view('my_profile', []).subscribe((rows) => {
      if (rows.status !== 'ready' || !this.realtimeFor) mine = false;
      else if (rows.data.length > 0) mine = true;
      else if (mine) {
        mine = false;
        void this.refreshMe().catch(() => {});
      }
    });
    this.stopWatchingApp = platform.onAppState((state) => {
      if (state === 'foreground') void this.refreshLocation();
    });
  }

  /** The current state, read once. */
  get current(): SessionState {
    let value: SessionState = { status: 'unknown' };
    this.state.subscribe((s) => (value = s))();
    return value;
  }

  get myDid(): string | null {
    const s = this.current;
    return s.status === 'signedIn' ? s.me.did : null;
  }

  /**
   * Called at startup: finds out from `GET /api/me` who the site's cookie belongs to. Called again
   * while `unavailable`, it tries once more.
   */
  async init(): Promise<void> {
    await this.refreshMe().catch((error: unknown) => {
      // A 401 has already signed out and a blocking 403 has already blocked. Anything else
      // (offline, a 503 while the social space is down) leaves who is signed in unknown.
      const status = this.current.status;
      if (status === 'unknown' || status === 'unavailable') {
        this.state.set({ status: 'unavailable', message: messageOf(error), ...(isApiError(error) ? { code: error.code } : {}) });
      }
    });
  }

  /**
   * The site's sign-in page, which comes back to `returnTo` (a path on this site) afterwards. The
   * same page grants the group permissions to a member who is `blocked` for `consent`. The caller
   * navigates there; nothing here does.
   */
  signInUrl(returnTo = '/'): string {
    return this.api.url(RAW_PATHS.login(returnTo));
  }

  /** Signs out of the site on this browser (`POST /logout`). */
  async signOut(): Promise<void> {
    try {
      await this.api.postSite(RAW_PATHS.logout);
    } catch {
      // Signing out locally matters more than telling the server; the session expires anyway.
    }
    await this.signedOutLocally();
  }

  /**
   * Signs out of every browser and phone, this one included (`POST /logout/everywhere`). Unlike
   * `signOut`, a failure is the caller's to show: someone doing this for a lost phone must know
   * whether it worked.
   */
  async signOutEverywhere(): Promise<void> {
    await this.api.postSite(RAW_PATHS.logoutEverywhere);
    await this.signedOutLocally();
  }

  /** Reloads `me` from the API (and connects realtime the first time). */
  async refreshMe(): Promise<MeResponse> {
    const me = await this.api.call('GET /api/me');
    this.setMe(me);
    return me;
  }

  /**
   * Finishes onboarding, with the location if the person shared it. The name, bio and picture
   * people see are the person's Dog Park profile, edited on the site's profile page.
   */
  async completeOnboarding(input: OnboardingRequest = {}): Promise<MeResponse> {
    const location = input.location ? normalizePersonLocation(input.location) : null;
    if (input.location && !location) throw invalid('That location is not a place on Earth.');
    const me = await this.api.call('POST /api/me/onboarding', { body: location ? { location } : {} });
    this.setMe(me);
    return me;
  }

  /**
   * Asks the device where it is (the browser or the system may ask the person first) and records
   * it as my last location. Called when the person taps "Share my location" or "Update".
   */
  async shareLocation(): Promise<ShareLocationResult> {
    const permission = await this.platform.location.permission();
    // A refused browser never asks again; asking would only fail without a word.
    if (permission === 'denied') return 'denied';
    if (permission === 'unsupported') return 'unavailable';
    const point = await this.platform.location.current({ fresh: true });
    if (!point) return (await this.platform.location.permission()) === 'denied' ? 'denied' : 'unavailable';
    await this.updateLocation(point);
    return 'shared';
  }

  async updateLocation(point: LatLng): Promise<MeResponse> {
    const location = normalizePersonLocation(point);
    if (!location) throw invalid('That location is not a place on Earth.');
    this.locationTriedAt = Date.now();
    const me = await this.api.call('PUT /api/me/location', { body: location });
    // Sharing again by hand undoes "Forget my location" on this device.
    await this.platform.storage.remove(LOCATION_PAUSED_KEY);
    this.setMe(me);
    return me;
  }

  /**
   * Forgets my location, and stops this device sending it again on its own: without that, a
   * phone that still allows location would put it straight back the next time the app opened.
   * Sharing by hand turns the automatic refresh back on.
   */
  async forgetLocation(): Promise<MeResponse> {
    await this.platform.storage.set(LOCATION_PAUSED_KEY, '1');
    const me = await this.api.call('DELETE /api/me/location');
    this.setMe(me);
    return me;
  }

  /** Whether this device sends my location on its own (false after "Forget my location"). */
  async locationRefreshOn(): Promise<boolean> {
    return (await this.platform.storage.get(LOCATION_PAUSED_KEY)) === null;
  }

  /**
   * Sends where the device is, without asking anyone: only when the person has already allowed
   * it, at most every `LOCATION_REFRESH_MS`. Runs when the app opens and comes to the front, so
   * someone who has moved into (or out of) a group's area does not have to do anything.
   */
  async refreshLocation(): Promise<void> {
    const s = this.current;
    if (s.status !== 'signedIn' || !s.me.onboarded || this.options.shareLocation === false) return;
    if (this.locating || Date.now() - this.locationTriedAt < LOCATION_REFRESH_MS) return;
    this.locating = true;
    try {
      // Not allowed yet is not an attempt: the next time the app opens may find it allowed.
      if (!(await this.locationRefreshOn())) return;
      if ((await this.platform.location.permission()) !== 'granted') return;
      this.locationTriedAt = Date.now();
      const point = await this.platform.location.current();
      if (point && this.myDid === s.me.did) await this.updateLocation(point);
    } catch {
      // Best effort: the last location stays as it was, and the person can update it by hand.
    } finally {
      this.locating = false;
    }
  }

  /** Runs `listener` whenever the person signs out (by choice or because the session ended) or becomes `blocked`. */
  onSignOut(listener: () => void): () => void {
    this.signOutListeners.add(listener);
    return () => this.signOutListeners.delete(listener);
  }

  /** Closes the connection and forgets listeners; for tearing the client down. */
  dispose(): void {
    this.stopWatchingSelf();
    this.stopWatchingApp();
    this.hub.detach();
    this.realtimeFor = '';
  }

  private setMe(me: MeResponse): void {
    const was = this.myDid;
    this.state.set({ status: 'signedIn', me });
    void this.ensureRealtime(me);
    if (was !== me.did) {
      this.locationTriedAt = 0;
      void this.refreshLocation();
    }
  }

  private async ensureRealtime(me: MeResponse): Promise<void> {
    const key = me.did;
    if (key === this.realtimeFor) return;
    this.realtimeFor = key;
    const attempt = (async () => {
      const options: RealtimeOptions = { baseUrl: this.api.baseUrl };
      const client = await this.connectRealtime(options);
      // Signed out (or switched accounts) while connecting.
      if (this.realtimeFor !== key) {
        client.close();
        return;
      }
      this.hub.attach(client);
    })();
    this.connecting = attempt;
    try {
      await attempt;
    } catch {
      // Let the next `refreshMe` try again.
      if (this.realtimeFor === key) this.realtimeFor = '';
    }
  }

  /** Resolves when the realtime connection attempt in progress (if any) has finished. */
  async whenConnected(): Promise<void> {
    await this.connecting;
  }

  /**
   * Blocks this session from outside: a session elsewhere was refused for a reason that holds here
   * too (the sign-in lacks a permission), so the app asks for it the way it does for its own.
   */
  block(reason: BlockedReason, message: string): void {
    this.blocked(reason, message);
  }

  /** The site session is fine but the social space is refused: stop as if signed out, without the sign-out. */
  private blocked(reason: BlockedReason, message: string): void {
    const wasSignedIn = this.current.status === 'signedIn';
    this.realtimeFor = '';
    this.hub.detach();
    this.state.set({ status: 'blocked', reason, message });
    // What this device holds of the person's groups and chats goes, as on a sign-out.
    if (wasSignedIn) for (const listener of this.signOutListeners) listener();
  }

  private async signedOutLocally(): Promise<void> {
    const wasSignedIn = this.current.status === 'signedIn';
    this.realtimeFor = '';
    this.locationTriedAt = 0;
    this.hub.detach();
    this.state.set({ status: 'signedOut' });
    if (wasSignedIn) for (const listener of this.signOutListeners) listener();
  }
}

/** Set on a device where the person chose "Forget my location". Not a secret: plain storage. */
const LOCATION_PAUSED_KEY = 'dogpark.location.paused';

/** How often, at most, the app sends the device's location on its own. */
export const LOCATION_REFRESH_MS = 10 * 60_000;

/** `denied`: the person (or their settings) said no. `unavailable`: the device could not tell. */
export type ShareLocationResult = 'shared' | 'denied' | 'unavailable';

export function invalid(message: string): ApiClientError {
  return new ApiClientError('InvalidRequest', message, 0);
}

export function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong. Please try again.';
}
