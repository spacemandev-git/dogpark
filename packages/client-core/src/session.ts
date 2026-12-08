/**
 * Who is signed in, and the realtime connection that goes with them.
 *
 * Web (cookie mode): signing in navigates the page to the API's login route, which redirects back
 * with an `HttpOnly` cookie; on the next load `init()` finds the session through `GET /api/me`.
 * Mobile (bearer mode): signing in opens an in-app browser that ends at `dogpark://auth?code=…`;
 * the code is exchanged at `POST /api/auth/exchange` for a bearer token kept in secure storage.
 * Any app on the phone can register for `dogpark://` and see that code, so the exchange also needs
 * a secret made when sign-in started and kept in secure storage until the link comes back.
 *
 * Once `me` is known, the session opens the SpacetimeDB connection and hands it to the hub. Any 401
 * from the API signs the person out locally and closes the connection.
 */

import { derived, writable, type Readable } from 'svelte/store';
import {
  LIMITS,
  RAW_PATHS,
  normalizePersonLocation,
  type LatLng,
  type MeResponse,
  type OnboardingRequest,
  type UpdateProfileRequest,
} from '@dogpark/shared';
import { newSignInProof } from '@dogpark/crypto';
import type { RealtimeClient, RealtimeOptions } from '@dogpark/stdb';
import { ApiClient, ApiClientError } from './api.ts';
import type { RealtimeHub } from './live.ts';
import type { Platform } from './platform.ts';

export type SessionState =
  /** Still finding out (startup). */
  | { status: 'unknown' }
  | { status: 'signedOut'; /** Why the last sign-in failed, for the person. */ error: string | null }
  | { status: 'signedIn'; me: MeResponse };

export type ConnectRealtime = (options: RealtimeOptions) => RealtimeClient | Promise<RealtimeClient>;

const TOKEN_KEY = 'dogpark.session';
/** The secret of the sign-in in progress. In storage, not memory: the link back may start the app afresh. */
const VERIFIER_KEY = 'dogpark.signin';

interface StoredToken {
  token: string;
  expiresAt: number;
}

export class Session {
  private readonly state = writable<SessionState>({ status: 'unknown' });
  private token: StoredToken | null = null;
  private realtimeFor = '';
  private signOutListeners = new Set<() => void>();
  /** One link can arrive twice (from the sign-in browser and from the system); they are handled in turn. */
  private redirects: Promise<void> = Promise.resolve();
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
  ) {
    this.api = new ApiClient({
      platform,
      baseUrl: apiBaseUrl,
      getToken: () => (this.token && this.token.expiresAt > Date.now() ? this.token.token : null),
      onUnauthorized: () => this.signedOutLocally(null),
    });
    // When the person signs out everywhere on another device, the connection this one has open
    // is not closed: it stops being them, and every view comes back empty. Their own profile row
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

  /** Called once at startup: restores a stored session, if any, and loads `me`. */
  async init(): Promise<void> {
    if (this.platform.auth === 'bearer') {
      const raw = await this.platform.secureStorage.get(TOKEN_KEY);
      this.token = parseStoredToken(raw);
      if (!this.token || this.token.expiresAt <= Date.now()) {
        this.token = null;
        if (raw) await this.platform.secureStorage.remove(TOKEN_KEY);
        this.state.set({ status: 'signedOut', error: null });
        return;
      }
    }
    await this.refreshMe().catch((error: unknown) => {
      // A 401 has already signed out. Anything else (offline at startup) leaves the session unknown
      // only if we never knew; show signed out with the reason so the UI is not stuck.
      if (this.current.status === 'unknown') this.state.set({ status: 'signedOut', error: messageOf(error) });
    });
  }

  /**
   * The URL of the API's sign-in page. Mobile sign-in needs a `challenge`; `signIn` and `signUp`
   * make one. `returnTo` is the website path to come back to afterwards (a shared event's page,
   * say); the API ignores anything that is not a path on Dog Park.
   */
  loginUrl(options: { mode: 'signin' | 'signup'; identifier?: string; challenge?: string; returnTo?: string }): string {
    return this.api.url(RAW_PATHS.login, {
      mode: options.mode,
      identifier: options.identifier?.trim() || undefined,
      client: this.platform.auth === 'bearer' ? 'mobile' : 'web',
      challenge: options.challenge,
      returnTo: options.returnTo || undefined,
    });
  }

  /**
   * Signs in with an existing atproto account (`identifier` is a handle or DID), or with Dog Park's
   * own PDS when it is omitted. On web this navigates away and does not return.
   */
  signIn(identifier?: string, returnTo?: string): Promise<void> {
    return this.startAuth({ mode: 'signin', ...(identifier ? { identifier } : {}), ...(returnTo ? { returnTo } : {}) });
  }

  /** Creates a new account on Dog Park's PDS. */
  signUp(returnTo?: string): Promise<void> {
    return this.startAuth({ mode: 'signup', ...(returnTo ? { returnTo } : {}) });
  }

  /**
   * Mobile: completes sign-in from a `dogpark://auth?code=…` (or `?error=…`) deep link. `signIn`
   * calls this itself; the app calls it when it was launched by the link instead.
   */
  handleAuthRedirect(url: string): Promise<void> {
    this.redirects = this.redirects.then(() => this.finishAuth(url));
    return this.redirects;
  }

  private async finishAuth(url: string): Promise<void> {
    // A link nobody here asked for (any page or app can open `dogpark://auth`) changes nothing.
    const verifier = await this.platform.secureStorage.get(VERIFIER_KEY);
    if (!verifier) return;
    await this.platform.secureStorage.remove(VERIFIER_KEY);
    const params = parseQuery(url);
    const error = params.get('error');
    if (error) {
      // The API puts the message for the person in `error` itself.
      this.state.set({ status: 'signedOut', error });
      return;
    }
    const code = params.get('code');
    if (!code) {
      this.state.set({ status: 'signedOut', error: 'Sign-in did not finish. Please try again.' });
      return;
    }
    try {
      const { sessionToken, expiresAt } = await this.api.call('POST /api/auth/exchange', { body: { code, verifier } });
      await this.storeToken({ token: sessionToken, expiresAt });
      await this.refreshMe();
    } catch (error) {
      this.state.set({ status: 'signedOut', error: messageOf(error) });
    }
  }

  /** Only against an API running with `DEV_AUTH=1`: signs in as a made-up account. */
  async signInDev(handle: string): Promise<void> {
    const { sessionToken, expiresAt } = await this.api.call('POST /api/auth/dev-login', { body: { handle } });
    if (this.platform.auth === 'bearer') await this.storeToken({ token: sessionToken, expiresAt });
    await this.refreshMe();
  }

  async signOut(): Promise<void> {
    try {
      await this.api.call('POST /api/auth/logout');
    } catch {
      // Signing out locally matters more than telling the server; the session expires anyway.
    }
    await this.signedOutLocally(null);
  }

  /**
   * Signs out of every browser and phone, this one included. Unlike `signOut`, a failure is the
   * caller's to show: someone doing this for a lost phone must know whether it worked.
   */
  async signOutEverywhere(): Promise<void> {
    await this.api.call('POST /api/auth/logout-all');
    await this.signedOutLocally(null);
  }

  /** Reloads `me` from the API (and connects realtime the first time). */
  async refreshMe(): Promise<MeResponse> {
    const me = await this.api.call('GET /api/me');
    this.setMe(me);
    return me;
  }

  async completeOnboarding(input: OnboardingRequest): Promise<MeResponse> {
    const displayName = input.displayName.trim();
    if (!displayName) throw invalid('Enter the name people will see.');
    if (displayName.length > LIMITS.displayNameMax) throw invalid(`Names can be at most ${LIMITS.displayNameMax} characters.`);
    const location = input.location ? normalizePersonLocation(input.location) : null;
    const me = await this.api.call('POST /api/me/onboarding', { body: location ? { displayName, location } : { displayName } });
    this.setMe(me);
    return me;
  }

  async updateProfile(input: UpdateProfileRequest): Promise<MeResponse> {
    if (input.displayName !== undefined) {
      const name = input.displayName.trim();
      if (!name) throw invalid('Enter the name people will see.');
      if (name.length > LIMITS.displayNameMax) throw invalid(`Names can be at most ${LIMITS.displayNameMax} characters.`);
      input = { ...input, displayName: name };
    }
    if (input.bio !== undefined && input.bio.length > LIMITS.bioMax) throw invalid(`A bio can be at most ${LIMITS.bioMax} characters.`);
    const me = await this.api.call('PATCH /api/me/profile', { body: input });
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
    if (s.status !== 'signedIn' || !s.me.onboarded) return;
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

  /** Runs `listener` whenever the person signs out (by choice or because the session ended). */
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

  private async startAuth(options: { mode: 'signin' | 'signup'; identifier?: string; returnTo?: string }): Promise<void> {
    if (this.platform.auth !== 'bearer') {
      // Web navigates away and comes back with a cookie.
      await this.platform.openAuth(this.loginUrl(options));
      return;
    }
    const proof = newSignInProof();
    await this.platform.secureStorage.set(VERIFIER_KEY, proof.verifier);
    const result = await this.platform.openAuth(this.loginUrl({ ...options, challenge: proof.challenge }));
    if (result) await this.handleAuthRedirect(result);
    // Closed without finishing: the half-made sign-in must not accept a link that turns up later.
    else await this.platform.secureStorage.remove(VERIFIER_KEY);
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
    const key = `${me.did} ${me.stdb.uri} ${me.stdb.database}`;
    if (key === this.realtimeFor) return;
    this.realtimeFor = key;
    const attempt = (async () => {
      const options: RealtimeOptions = {
        uri: me.stdb.uri,
        database: me.stdb.database,
        token: async () => (await this.api.call('GET /api/stdb/token')).token,
      };
      if (this.platform.WebSocket !== undefined) options.WebSocket = this.platform.WebSocket;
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

  private async storeToken(token: StoredToken): Promise<void> {
    this.token = token;
    if (this.platform.auth === 'bearer') await this.platform.secureStorage.set(TOKEN_KEY, JSON.stringify(token));
  }

  private async signedOutLocally(error: string | null): Promise<void> {
    const wasSignedIn = this.current.status === 'signedIn';
    this.token = null;
    this.realtimeFor = '';
    this.locationTriedAt = 0;
    this.hub.detach();
    this.state.set({ status: 'signedOut', error });
    if (this.platform.auth === 'bearer') await this.platform.secureStorage.remove(TOKEN_KEY);
    if (wasSignedIn) for (const listener of this.signOutListeners) listener();
  }
}

/** Set on a device where the person chose "Forget my location". Not a secret: plain storage. */
const LOCATION_PAUSED_KEY = 'dogpark.location.paused';

/** How often, at most, the app sends the device's location on its own. */
export const LOCATION_REFRESH_MS = 10 * 60_000;

/** `denied`: the person (or their settings) said no. `unavailable`: the device could not tell. */
export type ShareLocationResult = 'shared' | 'denied' | 'unavailable';

function parseStoredToken(raw: string | null): StoredToken | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<StoredToken>;
    if (typeof value.token === 'string' && typeof value.expiresAt === 'number') return { token: value.token, expiresAt: value.expiresAt };
  } catch {
    // Unreadable: treat as no session.
  }
  return null;
}

/** Query parameters of a URL of any scheme (`dogpark://auth?code=…`), without the URL class. */
export function parseQuery(url: string): Map<string, string> {
  const out = new Map<string, string>();
  const q = url.indexOf('?');
  if (q < 0) return out;
  const hash = url.indexOf('#', q);
  const query = url.slice(q + 1, hash < 0 ? undefined : hash);
  for (const part of query.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const key = decodeURIComponent((eq < 0 ? part : part.slice(0, eq)).replace(/\+/g, ' '));
    const value = eq < 0 ? '' : decodeURIComponent(part.slice(eq + 1).replace(/\+/g, ' '));
    if (!out.has(key)) out.set(key, value);
  }
  return out;
}

export function invalid(message: string): ApiClientError {
  return new ApiClientError('InvalidRequest', message, 0);
}

export function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong. Please try again.';
}
