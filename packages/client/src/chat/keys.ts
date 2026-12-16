/**
 * The encrypted-chat identity key of the signed-in person on this device: creating it with a
 * recovery passphrase, noticing when this device does not have it, unlocking it from the backup,
 * changing the passphrase, and pinning other people's public keys on first use.
 *
 * The private key is kept only in the platform's secure storage (and, encrypted with the
 * passphrase, in the server-side backup). It is never logged and never sent anywhere in the clear.
 */

import { derived, writable, type Readable } from 'svelte/store';
import type { KeyBackup, MeResponse } from '@dogpark/shared';
import { peek } from '../live.ts';
import type { Platform } from '../platform.ts';
import type { Session } from '../session.ts';
import type { ChatCrypto, Identity } from './crypto.ts';

export type E2eeState =
  | { status: 'signedOut' }
  /** Reading this device's key from secure storage. */
  | { status: 'loading' }
  /** The account has no encrypted-chat key yet: offer to set one up with a recovery passphrase. */
  | { status: 'needsSetup' }
  /**
   * The account has a key but this device does not hold it (a new device, or a key that does not
   * match the account's). With `hasBackup`, ask for the recovery passphrase; without, the only way
   * forward is `reset`.
   */
  | { status: 'locked'; hasBackup: boolean; reason: 'noDeviceKey' | 'keyMismatch' }
  | { status: 'ready'; publicKey: string };

export type ChatErrorCode =
  | 'locked'
  | 'wrongPassphrase'
  | 'weakPassphrase'
  /** Someone has not set up encrypted chat, so nothing can be sealed to them. */
  | 'noPublicKey'
  /**
   * Someone's public key is not the one this device first saw for them. Nothing is sealed to the
   * new key until the person using this device accepts it (`KeyManager.acceptKey`).
   */
  | 'keyChanged'
  /** The chat key for this epoch has not arrived or cannot be opened. */
  | 'keyUnavailable'
  /**
   * What the server offers does not match what this device knows of the chat: an older key than
   * one already used, or a key made for other people than the chat shows. Nothing was sent.
   */
  | 'untrusted'
  /** Someone else changed the chat at the same moment, and retrying did not help. */
  | 'conflict'
  | 'notAllowed'
  | 'invalid'
  | 'failed';

export class ChatError extends Error {
  override readonly name = 'ChatError';
  constructor(
    readonly code: ChatErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const secretKeyName = (did: string) => `dogpark.e2ee.${did}`;
const pinsKeyName = (did: string) => `dogpark.e2eePins.${did}`;
/** The pins while this device holds no key, sealed to that key: they name the people one talks to. */
const sealedPinsName = (did: string) => `dogpark.e2eePinsSealed.${did}`;
/** Where the chat engine keeps the chat keys this device has opened, each sealed to my own key. */
export const keptChatKeysName = (did: string) => `dogpark.chatKeys.${did}`;

interface DeviceKey {
  did: string;
  secretKey: string | null;
  loaded: boolean;
}

/** The public keys this device trusts, by the DID they belong to. */
export interface Pins {
  /** Whose device list this is. Empty until it has been read from storage. */
  did: string;
  keys: ReadonlyMap<string, string>;
}

const NO_PINS: Pins = { did: '', keys: new Map() };

export class KeyManager {
  private readonly device = writable<DeviceKey>({ did: '', secretKey: null, loaded: false });
  private identityCache: Identity | null = null;
  private readonly pinned = writable<Pins>(NO_PINS);
  private pinsLoading: Promise<void> = Promise.resolve();
  private pinsWrite: Promise<void> = Promise.resolve();
  private readonly acceptListeners = new Set<(did: string) => void>();
  private loadingFor = '';

  readonly state: Readable<E2eeState>;
  /**
   * Trust on first use: the first public key this device saw for each person. The chat engine
   * opens and seals keys with these, not with whatever the server publishes today.
   */
  readonly pins: Readable<Pins>;

  constructor(
    private readonly platform: Platform,
    private readonly session: Session,
    private readonly crypto: ChatCrypto,
  ) {
    this.state = derived([session.me, this.device], ([me, device]) => computeE2eeState(me, device, crypto));
    this.pins = { subscribe: this.pinned.subscribe };
    session.me.subscribe((me) => {
      if (!me) {
        this.identityCache = null;
        this.pinned.set(NO_PINS);
        this.loadingFor = '';
        this.device.set({ did: '', secretKey: null, loaded: false });
        return;
      }
      if (this.loadingFor === me.did) return;
      this.loadingFor = me.did;
      this.pinned.set(NO_PINS);
      this.pinsLoading = this.loadPins(me.did);
      this.device.set({ did: me.did, secretKey: null, loaded: false });
      void platform.secureStorage.get(secretKeyName(me.did)).then(
        (secretKey) => {
          if (this.loadingFor === me.did) this.device.set({ did: me.did, secretKey, loaded: true });
        },
        () => {
          if (this.loadingFor === me.did) this.device.set({ did: me.did, secretKey: null, loaded: true });
        },
      );
    });
  }

  /** My identity, when this device holds the account's key. */
  identity(): Identity | null {
    const state = peek(this.state);
    const device = peek(this.device);
    if (state.status !== 'ready' || !device.secretKey) return null;
    if (this.identityCache?.did !== device.did || this.identityCache.secretKey !== device.secretKey) {
      this.identityCache = { did: device.did, secretKey: device.secretKey };
    }
    return this.identityCache;
  }

  requireIdentity(): Identity {
    const identity = this.identity();
    if (!identity) throw new ChatError('locked', 'Unlock encrypted chats with your recovery passphrase first.');
    return identity;
  }

  /** Checks a recovery passphrase against the strength rule, for live feedback while typing. */
  checkPassphrase(passphrase: string): { ok: boolean; message: string } {
    return this.crypto.checkPassphrase(passphrase);
  }

  /** First-time setup: makes a key pair, backs it up under `passphrase`, and publishes the public key. */
  async setup(passphrase: string, onProgress?: (fraction: number) => void): Promise<void> {
    const me = this.requireMe();
    if (me.e2ee.publicKey) throw new ChatError('invalid', 'Encrypted chat is already set up for this account. Unlock it with your recovery passphrase.');
    await this.install(me, passphrase, onProgress);
  }

  /**
   * Starts over with a new key, for someone who lost their passphrase. Chats they were in stay
   * unreadable until someone adds them again or the membership changes.
   */
  async reset(passphrase: string, onProgress?: (fraction: number) => void): Promise<void> {
    const me = this.requireMe();
    await this.install(me, passphrase, onProgress);
    // Sealed to the key given up, so nothing can open them now.
    await this.platform.storage.remove(sealedPinsName(me.did)).catch(() => undefined);
  }

  /** Restores this device's key from the server-side backup. */
  async unlock(passphrase: string, onProgress?: (fraction: number) => void): Promise<void> {
    const me = this.requireMe();
    if (!me.e2ee.publicKey) throw new ChatError('invalid', 'Encrypted chat is not set up for this account yet.');
    const { keyBackup } = await this.session.api.call('GET /api/me/e2ee/backup');
    if (!keyBackup) throw new ChatError('invalid', 'There is no backup of your key to restore. You can start over with a new key.');
    const secretKey = await this.restore(keyBackup, passphrase, onProgress);
    if (this.crypto.publicKeyOf(secretKey) !== me.e2ee.publicKey) {
      throw new ChatError('failed', 'This backup holds an older key than the one your account uses now. You can start over with a new key.');
    }
    // Before the key is in use, so nothing is checked against the keys noted while it was away.
    await this.restorePins(me.did, { did: me.did, secretKey });
    await this.storeSecret(me.did, secretKey);
  }

  /** Re-encrypts the backup under a new passphrase, after checking the current one. */
  async changePassphrase(current: string, next: string, onProgress?: (fraction: number) => void): Promise<void> {
    const identity = this.requireIdentity();
    const { keyBackup } = await this.session.api.call('GET /api/me/e2ee/backup');
    if (keyBackup) {
      const secret = await this.restore(keyBackup, current, (f) => onProgress?.(f / 2));
      if (secret !== identity.secretKey) throw new ChatError('failed', 'The stored backup does not match this device’s key.');
    }
    const backup = await this.backup(identity.secretKey, next, (f) => onProgress?.(keyBackup ? 0.5 + f / 2 : f));
    await this.session.api.call('PUT /api/me/e2ee', { body: { publicKey: this.crypto.publicKeyOf(identity.secretKey), keyBackup: backup } });
    await this.session.refreshMe();
  }

  /**
   * Removes the key from this device. It can be restored with the passphrase. `did` is for a
   * person whose session has just ended (signing out everywhere), when there is no one signed in
   * to ask whose key it is.
   */
  async forgetDevice(did: string | null = this.session.myDid): Promise<void> {
    if (!did) return;
    await this.sealPins(did);
    await this.platform.secureStorage.remove(secretKeyName(did));
    // Unreadable without the key, but they name the chats this device was in.
    await this.platform.storage.remove(keptChatKeysName(did)).catch(() => undefined);
    if (this.session.myDid !== did) return;
    this.identityCache = null;
    this.pinned.set({ did, keys: new Map() });
    this.device.set({ did, secretKey: null, loaded: true });
  }

  /**
   * The people one talks to are named by the pins, so they do not stay readable once the key is
   * gone. Nor are they dropped: then whatever key the server published next would be trusted as
   * though first seen. So they are sealed to the key, and come back with it (`restorePins`).
   */
  private async sealPins(did: string): Promise<void> {
    await this.pinsWrite;
    try {
      const [secretKey, pins] = await Promise.all([this.platform.secureStorage.get(secretKeyName(did)), this.platform.storage.get(pinsKeyName(did))]);
      if (secretKey && pins) await this.platform.storage.set(sealedPinsName(did), await this.crypto.sealToSelf(pins, { did, secretKey }));
    } catch {
      // Not sealed: then they are not kept either, as before there were pins at all.
    }
    await this.platform.storage.remove(pinsKeyName(did)).catch(() => undefined);
  }

  /**
   * Puts back the pins `sealPins` sealed. Where one was noted again meanwhile, the sealed one wins:
   * it was seen first, and the key in use now shows as changed until the person accepts it.
   */
  private async restorePins(did: string, identity: Identity): Promise<void> {
    const sealed = await this.platform.storage.get(sealedPinsName(did)).catch(() => null);
    if (!sealed) return;
    let earlier: Record<string, unknown>;
    try {
      earlier = JSON.parse(await this.crypto.openFromSelf(sealed, identity)) as Record<string, unknown>;
    } catch {
      return; // Sealed to another key; it stays until a reset clears it.
    }
    const pins = await this.loadedPins();
    if (pins?.did === did) {
      const keys = new Map(pins.keys);
      for (const [who, key] of Object.entries(earlier)) if (typeof key === 'string') keys.set(who, key);
      this.pinned.set({ did, keys });
      const json = JSON.stringify(Object.fromEntries(keys));
      this.pinsWrite = this.pinsWrite.then(() => this.platform.storage.set(pinsKeyName(did), json)).catch(() => undefined);
      await this.pinsWrite;
    }
    await this.platform.storage.remove(sealedPinsName(did)).catch(() => undefined);
  }

  /**
   * Trust on first use: remembers the first public key seen for each person, and reports whether
   * the key now published differs from it.
   */
  async checkPin(did: string, publicKey: string): Promise<{ changed: boolean; firstSeen: boolean }> {
    const pins = await this.loadedPins();
    if (!pins || !publicKey || did === pins.did) return { changed: false, firstSeen: false };
    const known = pins.keys.get(did);
    if (known === publicKey) return { changed: false, firstSeen: false };
    if (known) return { changed: true, firstSeen: false };
    this.setPin(did, publicKey);
    await this.pinsWrite;
    return { changed: false, firstSeen: true };
  }

  /**
   * `checkPin` for a key met while showing or opening something: remembers it if it is the first
   * for that person, and never replaces one. Does nothing until the pins have been read.
   */
  noteKey(did: string, publicKey: string): void {
    const pins = peek(this.pinned);
    if (!pins.did || !publicKey || did === pins.did || pins.keys.has(did)) return;
    this.setPin(did, publicKey);
  }

  /** Accepts a person's new public key after the person compared safety numbers. */
  async acceptKey(did: string, publicKey: string): Promise<void> {
    const pins = await this.loadedPins();
    if (!pins || !publicKey || did === pins.did) return;
    if (pins.keys.get(did) !== publicKey) {
      this.setPin(did, publicKey);
      await this.pinsWrite;
    }
    for (const listener of this.acceptListeners) listener(did);
  }

  /** Calls `listener` with the DID each time a person's new key is accepted on this device. */
  onKeyAccepted(listener: (did: string) => void): () => void {
    this.acceptListeners.add(listener);
    return () => this.acceptListeners.delete(listener);
  }

  private async loadPins(me: string): Promise<void> {
    const keys = new Map<string, string>();
    try {
      const parsed: unknown = JSON.parse((await this.platform.storage.get(pinsKeyName(me))) ?? '{}');
      if (parsed && typeof parsed === 'object') for (const [k, v] of Object.entries(parsed)) if (typeof v === 'string') keys.set(k, v);
    } catch {
      // A damaged or unreadable pin list starts over.
    }
    if (this.loadingFor === me) this.pinned.set({ did: me, keys });
  }

  /** The pins of whoever is signed in, once read; null when signed out. */
  private async loadedPins(): Promise<Pins | null> {
    const me = this.session.myDid;
    if (!me) return null;
    await this.pinsLoading;
    const pins = peek(this.pinned);
    return pins.did === me ? pins : null;
  }

  private setPin(did: string, publicKey: string): void {
    const pins = peek(this.pinned);
    if (!pins.did) return;
    const keys = new Map(pins.keys).set(did, publicKey);
    this.pinned.set({ did: pins.did, keys });
    const name = pinsKeyName(pins.did);
    const json = JSON.stringify(Object.fromEntries(keys));
    // One write at a time, in order, so an older list never lands on top of a newer one.
    this.pinsWrite = this.pinsWrite.then(() => this.platform.storage.set(name, json)).catch(() => undefined);
  }

  private async install(me: MeResponse, passphrase: string, onProgress?: (fraction: number) => void): Promise<void> {
    const check = this.crypto.checkPassphrase(passphrase);
    if (!check.ok) throw new ChatError('weakPassphrase', check.message);
    const { publicKey, secretKey } = this.crypto.generateIdentity();
    const keyBackup = await this.backup(secretKey, passphrase, onProgress);
    // Keep the key on the device before publishing, so a crash in between cannot lose it.
    await this.platform.secureStorage.set(secretKeyName(me.did), secretKey);
    await this.session.api.call('PUT /api/me/e2ee', { body: { publicKey, keyBackup } });
    this.device.set({ did: me.did, secretKey, loaded: true });
    await this.session.refreshMe();
  }

  private async backup(secretKey: string, passphrase: string, onProgress?: (fraction: number) => void): Promise<KeyBackup> {
    try {
      return await this.crypto.createBackup(secretKey, passphrase, onProgress);
    } catch (error) {
      if (this.crypto.failureOf(error) === 'weakPassphrase') throw new ChatError('weakPassphrase', error instanceof Error ? error.message : 'Choose a longer passphrase.');
      throw error;
    }
  }

  private async restore(backup: KeyBackup, passphrase: string, onProgress?: (fraction: number) => void): Promise<string> {
    try {
      return await this.crypto.restoreBackup(backup, passphrase, onProgress);
    } catch (error) {
      if (this.crypto.failureOf(error) === 'wrongPassphrase') throw new ChatError('wrongPassphrase', 'That passphrase does not unlock your key. Check it and try again.');
      throw error;
    }
  }

  private async storeSecret(did: string, secretKey: string): Promise<void> {
    await this.platform.secureStorage.set(secretKeyName(did), secretKey);
    this.device.set({ did, secretKey, loaded: true });
  }

  private requireMe(): MeResponse {
    const s = this.session.current;
    if (s.status !== 'signedIn') throw new ChatError('invalid', 'Sign in first.');
    return s.me;
  }
}

function computeE2eeState(me: MeResponse | null, device: DeviceKey, crypto: ChatCrypto): E2eeState {
  if (!me) return { status: 'signedOut' };
  if (device.did !== me.did || !device.loaded) return { status: 'loading' };
  const published = me.e2ee.publicKey;
  if (!published) return { status: 'needsSetup' };
  if (!device.secretKey) return { status: 'locked', hasBackup: me.e2ee.hasBackup, reason: 'noDeviceKey' };
  let mine = '';
  try {
    mine = crypto.publicKeyOf(device.secretKey);
  } catch {
    mine = '';
  }
  if (mine !== published) return { status: 'locked', hasBackup: me.e2ee.hasBackup, reason: 'keyMismatch' };
  return { status: 'ready', publicKey: published };
}
