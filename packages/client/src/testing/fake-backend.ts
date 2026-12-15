/**
 * A whole fake social backend for tests: the in-memory realtime server of `fake-realtime.ts` plus
 * the API routes a signed-in client needs (`me`, encrypted-chat keys, encrypted media,
 * notification settings) and the site's `POST /logout` and `/logout/everywhere`. A device's
 * session cookie is simply the DID it is signed in as.
 * Each simulated person gets their own platform and their own `createSocialClient` client.
 */

import {
  isDefaultNotifySettings,
  isNotifyScope,
  notifySettingId,
  notifySettingsJson,
  parseLocationColumn,
  parseNotifySettings,
  type KeyBackup,
  type LatLng,
  type MeResponse,
} from '@dogpark/shared';
import { createSocialClient, type SocialClient } from '../client.ts';
import type { ChatCrypto } from '../chat/crypto.ts';
import { createFakePlatform, type FakeHttpHandler, type FakeHttpReply, type FakePlatform } from './fake-platform.ts';
import { FakeServer, type FakeRealtimeClient, type FakeServerOptions } from './fake-realtime.ts';

export const API_BASE = 'https://dogpark.test';

export interface FakePerson {
  did: string;
  social: SocialClient;
  platform: FakePlatform;
  /** The person's current realtime connection, once connected. */
  realtime(): FakeRealtimeClient;
}

export class FakeBackend {
  readonly server: FakeServer;
  readonly backups = new Map<string, KeyBackup>();
  readonly media = new Map<string, Uint8Array>();
  /** Extra routes, keyed `"<METHOD> <path>"` with literal paths; checked before the built-in ones. */
  readonly routes = new Map<string, (did: string | null, request: Parameters<FakeHttpHandler>[0]) => FakeHttpReply | Promise<FakeHttpReply>>();
  /** People the API refuses with a 403 (`SocialConsentNeeded` / `SocialUnsupported`) though signed in. */
  readonly refused = new Map<string, 'consent' | 'unsupported'>();
  /** Cookies ended by a sign-out everywhere: the device still sends them, and the site no longer knows them. */
  private readonly ended = new Set<string>();
  private nextMedia = 1;

  constructor(options: FakeServerOptions = {}) {
    this.server = new FakeServer(options);
  }

  /** `location` is the person's last location, or none. */
  addUser(did: string, handle: string, displayName: string, location: LatLng | null = null): void {
    this.server.write((t) => {
      t.user.push({ did, handle, displayName, avatarUrl: '', bio: '', e2eePublicKey: '', createdAt: 1, updatedAt: 1 });
      t.userPrivate.push({ did, onboarded: true, keyBackup: '', location: location ? JSON.stringify({ ...location, at: 1 }) : '' });
    });
  }

  me(did: string): MeResponse {
    const user = this.server.tables.user.find((u) => u.did === did);
    const priv = this.server.tables.userPrivate.find((u) => u.did === did);
    if (!user) throw new Error(`No such user ${did}`);
    return {
      did,
      handle: user.handle,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      bio: user.bio,
      location: parseLocationColumn(priv?.location ?? ''),
      onboarded: priv?.onboarded ?? false,
      e2ee: { publicKey: user.e2eePublicKey || null, hasBackup: this.backups.has(did) },
      map: { tileUrl: '/map/tiles/{z}/{x}/{y}.png', attribution: '© OpenStreetMap contributors', maxZoom: 19 },
    };
  }

  readonly handler: FakeHttpHandler = async (request) => {
    const did = request.cookie && !this.ended.has(request.cookie) ? request.cookie : null;
    const key = `${request.method} ${request.path}`;
    const extra = this.routes.get(key);
    if (extra) return extra(did, request);
    // The site's own form endpoints, asked for JSON as the client does.
    if (key === 'POST /logout') return { body: { ok: true }, setCookie: null };
    if (key === 'POST /logout/everywhere') {
      if (!did) return { status: 401, body: { error: 'AuthRequired', message: 'Please sign in again.' } };
      this.ended.add(did);
      this.server.cutOff(did);
      return { body: { ok: true }, setCookie: null };
    }
    if (!did || !this.server.tables.user.some((u) => u.did === did)) return { status: 401, body: { error: 'AuthRequired', message: 'Please sign in again.' } };
    const refused = this.refused.get(did);
    if (refused === 'consent') return { status: 403, body: { error: 'SocialConsentNeeded', message: 'Sign in once more to let this app post in groups for you.' } };
    if (refused === 'unsupported') return { status: 403, body: { error: 'SocialUnsupported', message: 'Your account’s server does not allow what groups need.' } };
    switch (key) {
      case 'GET /api/me':
        return { body: this.me(did) };
      case 'PUT /api/me/e2ee': {
        const body = request.json as { publicKey: string; keyBackup: KeyBackup };
        this.backups.set(did, body.keyBackup);
        this.server.write((t) => {
          const u = t.user.find((x) => x.did === did)!;
          u.e2eePublicKey = body.publicKey;
        });
        return { body: { ok: true } };
      }
      case 'PUT /api/me/location': {
        const point = request.json as LatLng;
        this.server.write((t) => {
          const p = t.userPrivate.find((x) => x.did === did)!;
          p.location = JSON.stringify({ latitude: point.latitude, longitude: point.longitude, at: Date.now() });
        });
        return { body: this.me(did) };
      }
      case 'DELETE /api/me/location':
        this.server.write((t) => {
          t.userPrivate.find((x) => x.did === did)!.location = '';
        });
        return { body: this.me(did) };
      case 'GET /api/me/e2ee/backup':
        return { body: { keyBackup: this.backups.get(did) ?? null } };
      case 'PUT /api/notify-settings': {
        // As the API stores it, without the membership check: tests here are about the client.
        const body = request.json as { scope: unknown; target: string; settings: unknown };
        if (!isNotifyScope(body.scope)) return { status: 400, body: { error: 'InvalidRequest', message: 'scope' } };
        const scope = body.scope;
        const settings = parseNotifySettings(scope, body.settings);
        if (!settings) return { status: 400, body: { error: 'InvalidRequest', message: 'settings' } };
        const id = notifySettingId(did, scope, body.target);
        this.server.write((t) => {
          t.notifySetting = t.notifySetting.filter((r) => r.id !== id);
          if (!isDefaultNotifySettings(scope, settings)) {
            t.notifySetting.push({ id, did, scope, target: body.target, settings: notifySettingsJson(scope, settings), updatedAt: Date.now() });
          }
        });
        return { body: { ok: true } };
      }
      case 'POST /api/media/encrypted': {
        const id = `m${this.nextMedia++}`;
        this.media.set(id, (request.body as Uint8Array).slice());
        return { body: { id } };
      }
    }
    const stored = /^\/api\/media\/([^/]+)$/.exec(request.path);
    if (request.method === 'DELETE' && stored) {
      this.media.delete(decodeURIComponent(stored[1]!));
      return { body: { ok: true } };
    }
    const mediaMatch = /^\/media\/([^/]+)$/.exec(request.path);
    if (request.method === 'GET' && mediaMatch) {
      const bytes = this.media.get(decodeURIComponent(mediaMatch[1]!));
      return bytes ? { bytes } : { status: 404, body: { error: 'NotFound', message: 'No such file.' } };
    }
    return { status: 404, body: { error: 'NotFound', message: `No fake route for ${key}` } };
  };

  /**
   * A person signed in to the site on their own device (it holds the session cookie). Call
   * `social.init()` to connect. Pass the `platform` of an earlier person to start the app again on
   * the same device, still signed in.
   */
  person(did: string, crypto: ChatCrypto, device?: FakePerson['platform']): FakePerson {
    const platform = device ?? createFakePlatform({ handler: this.handler });
    if (!device) platform.cookie = did;
    let current: FakeRealtimeClient | null = null;
    const social = createSocialClient({
      platform,
      apiBaseUrl: API_BASE,
      crypto,
      connectRealtime: () => {
        current = this.server.connect(did);
        return current;
      },
    });
    return {
      did,
      social,
      platform,
      realtime: () => {
        if (!current) throw new Error(`${did} is not connected`);
        return current;
      },
    };
  }
}
