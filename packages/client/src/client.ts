/**
 * `createSocialClient`: the one object an app creates at startup. It wires the platform, the API client,
 * the realtime hub and every feature module together and hands the UI their stores and actions.
 */

import type { Readable } from 'svelte/store';
import type { ApiClient } from './api.ts';
import { Channels } from './channels.ts';
import { createChatCrypto } from './chat/crypto-adapter.ts';
import type { ChatCrypto } from './chat/crypto.ts';
import { ChatEngine } from './chat/engine.ts';
import { KeyManager } from './chat/keys.ts';
import { Composer } from './composer.ts';
import { Events } from './events.ts';
import { Feed } from './feed.ts';
import { Groups } from './groups.ts';
import { RealtimeHub, type ConnectionStatus } from './live.ts';
import { Media } from './media.ts';
import { Moderation } from './moderation.ts';
import { Notifications } from './notifications.ts';
import { People } from './people.ts';
import { Profiles } from './profiles.ts';
import { NotifySettings } from './notify-settings.ts';
import type { Platform } from './platform.ts';
import { Push } from './push.ts';
import { rebasePaths, rebasedRealtime } from './remote.ts';
import { Session, type ConnectRealtime } from './session.ts';
import type { BlockedReason } from './api.ts';

export interface SocialClientOptions {
  platform: Platform;
  /** Origin of the API, such as `https://dogpark.space` (web may pass its own origin). */
  apiBaseUrl: string;
  /** `connectRealtime` from `@dogpark/index` (tests pass an in-memory fake). */
  connectRealtime: ConnectRealtime;
  /** Defaults to `@dogpark/crypto`. */
  crypto?: ChatCrypto;
  /**
   * Set for a group's home on another deployment, reached at `<origin>/remote/<home host>`: its paths
   * are rebased under `prefix`, the device's location is never sent on its own, and a 401 or a
   * refused permission goes to the app's own session to settle. Such a client has no encrypted chat
   * and no push: those belong to the person's own deployment.
   */
  elsewhere?: {
    prefix: string;
    onUnauthorized: () => void;
    onBlocked: (reason: BlockedReason, message: string) => void;
  };
}

export interface SocialClient {
  api: ApiClient;
  /** `session.session` (signed in or out), `session.me`, sign in/up/out, onboarding, profile, location. */
  session: Session;
  /** The realtime connection: `offline` until signed in, then `connecting`, `connected` or `disconnected`. */
  connection: Readable<ConnectionStatus>;
  people: People;
  /** People search and other people's public profiles. */
  profiles: Profiles;
  groups: Groups;
  feed: Feed;
  channels: Channels;
  events: Events;
  notifications: Notifications;
  /** My notification settings per group, chat and event. */
  notifySettings: NotifySettings;
  /** This device's encrypted-chat key: setup, unlock, passphrase changes. */
  e2ee: KeyManager;
  chats: ChatEngine;
  media: Media;
  composer: Composer;
  moderation: Moderation;
  push: Push;
  /** Call at startup: restores the session and connects. Call again to retry while the session is `unavailable`. */
  init(): Promise<void>;
  /**
   * Signs out: unregisters push for this device, optionally removes the encrypted-chat key from it
   * (it can be restored with the passphrase), and ends the session.
   */
  signOut(options?: { forgetChatKey?: boolean }): Promise<void>;
  /**
   * Signs out of every browser and phone, this one included. Throws if the server did not do
   * it, and then this device is still signed in and still has its chat key: the key is removed
   * only afterwards, so a failure never costs someone their key for nothing.
   */
  signOutEverywhere(options?: { forgetChatKey?: boolean }): Promise<void>;
  /** Closes the connection and stops listening to the platform. */
  dispose(): void;
}

export function createSocialClient(options: SocialClientOptions): SocialClient {
  const { platform } = options;
  const hub = new RealtimeHub();
  const elsewhere = options.elsewhere;
  const session = elsewhere
    ? new Session(platform, options.apiBaseUrl, hub, rebasedRealtime(options.connectRealtime, elsewhere.prefix), {
        shareLocation: false,
        onUnauthorized: elsewhere.onUnauthorized,
        onBlocked: elsewhere.onBlocked,
        transform: (value) => rebasePaths(value, elsewhere.prefix),
      })
    : new Session(platform, options.apiBaseUrl, hub, options.connectRealtime);
  const people = new People(hub);
  const groups = new Groups(hub, session, people);
  const crypto = options.crypto ?? createChatCrypto();
  const e2ee = new KeyManager(platform, session, crypto);
  const push = new Push(platform, session);

  // Media tokens are short-lived; coming back to the app is a good moment to renew `me`.
  const offAppState = platform.onAppState((state) => {
    if (state === 'foreground' && session.current.status === 'signedIn') void session.refreshMe().catch(() => {});
  });

  const chats = new ChatEngine(hub, session, people, e2ee, crypto, platform);

  return {
    api: session.api,
    session,
    connection: hub.status,
    people,
    profiles: new Profiles(session),
    groups,
    feed: new Feed(hub, session, people, groups),
    channels: new Channels(hub, session, people),
    events: new Events(hub, session, people, groups),
    notifications: new Notifications(hub, people),
    notifySettings: new NotifySettings(hub, session, (chatId, muted) => chats.setMuted(chatId, muted)),
    e2ee,
    chats,
    media: new Media(session),
    composer: new Composer(session),
    moderation: new Moderation(session),
    push,
    init: () => session.init(),
    async signOut(signOutOptions) {
      // Elsewhere there is no site session of its own to end: dropping the client is the sign-out.
      if (elsewhere) return;
      await push.unregister().catch(() => {});
      if (signOutOptions?.forgetChatKey) await e2ee.forgetDevice();
      await session.signOut();
    },
    async signOutEverywhere(signOutOptions) {
      if (elsewhere) return;
      const did = session.myDid;
      await push.unregister().catch(() => {});
      await session.signOutEverywhere();
      if (signOutOptions?.forgetChatKey) await e2ee.forgetDevice(did);
    },
    dispose() {
      offAppState();
      session.dispose();
    },
  };
}
