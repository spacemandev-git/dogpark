/**
 * The encryption operations the chat engine needs, and nothing more. `crypto-adapter.ts` binds
 * them to `@dogpark/crypto`; tests may substitute their own. Keys cross this boundary as base64url
 * strings (identity keys) or raw bytes (chat keys), so the engine never sees a crypto library type.
 */

import type { ChatPayload, KeyBackup } from '@dogpark/shared';
import type { WrappedKeyInput } from '@dogpark/index';

export interface Identity {
  did: string;
  /** X25519 private key, base64url. Lives in secure storage only. */
  secretKey: string;
}

export interface PublicIdentity {
  did: string;
  /** X25519 public key, base64url (`user.e2eePublicKey`). */
  publicKey: string;
}

export interface EpochContext {
  chatId: string;
  epoch: number;
}

/**
 * A chat key as whoever sealed it handed it over: the key, and the two things they stated about
 * it, which the engine checks before trusting the key (see `ChatEngine.openKeys`).
 */
export interface OpenedKey {
  key: Uint8Array;
  /** Digest of the DIDs the key was sealed for, base64url. Compare with `membersDigest`. */
  members: string;
  /** Ties the key to the one of the epoch before it, base64url. Check with `linksTo`. */
  link: string;
}

/** Why a crypto operation failed, in terms the engine acts on. */
export type CryptoFailure =
  | 'wrongPassphrase'
  | 'weakPassphrase'
  /** Wrong key, wrong context, or altered data. */
  | 'decryptFailed'
  /** Decrypted, but the content is not a valid payload or title. */
  | 'invalidPayload'
  /** A public key that cannot be used (malformed or low-order). */
  | 'badKey'
  | 'other';

export interface ChatCrypto {
  generateIdentity(): { publicKey: string; secretKey: string };
  /** The public key of a stored secret key. Throws if the secret is malformed. */
  publicKeyOf(secretKey: string): string;
  checkPassphrase(passphrase: string): { ok: boolean; message: string };
  createBackup(secretKey: string, passphrase: string, onProgress?: (fraction: number) => void): Promise<KeyBackup>;
  /** Answers the secret key. Throws (`wrongPassphrase`) if the passphrase does not open it. */
  restoreBackup(backup: KeyBackup, passphrase: string, onProgress?: (fraction: number) => void): Promise<string>;

  newChatKey(): Uint8Array;
  /**
   * Seals one chat key to every member (the wrapper included, if a member), stating that it is for
   * exactly these members and that it follows `previousKey` (null for a new chat's first key).
   */
  wrapForMembers(chatKey: Uint8Array, wrapper: Identity, members: readonly PublicIdentity[], ctx: EpochContext, previousKey: Uint8Array | null): WrappedKeyInput[];
  /** Opens a chat key sealed to me by `wrapper`. */
  unwrap(wrappedKey: string, me: Identity, wrapper: PublicIdentity, ctx: EpochContext): OpenedKey;
  /** Seals a key I have opened to myself, with what was stated about it unchanged, to keep on this device. */
  sealForKeeping(opened: OpenedKey, me: Identity, ctx: EpochContext): string;
  /** Encrypts text so that only my own key opens it, to keep on this device (my list of other people's keys). */
  sealToSelf(text: string, me: Identity): Promise<string>;
  /** Opens what `sealToSelf` made. Throws if my key is not the one it was sealed with. */
  openFromSelf(sealed: string, me: Identity): Promise<string>;
  /** The digest a key sealed for exactly these DIDs carries, whatever their order. */
  membersDigest(dids: readonly string[]): string;
  /** Whether `link` is what someone holding `previousKey` would have sealed into the key of `ctx.epoch`. */
  linksTo(link: string, previousKey: Uint8Array, ctx: EpochContext): boolean;

  encryptMessage(payload: ChatPayload, chatKey: Uint8Array, ctx: EpochContext & { senderDid: string }): { nonce: string; ciphertext: string };
  decryptMessage(message: { nonce: string; ciphertext: string }, chatKey: Uint8Array, ctx: EpochContext & { senderDid: string }): ChatPayload;
  encryptTitle(title: string, chatKey: Uint8Array, ctx: EpochContext): string;
  decryptTitle(title: string, chatKey: Uint8Array, ctx: EpochContext): string;

  encryptFile(bytes: Uint8Array, onProgress?: (fraction: number) => void): Promise<{ ciphertext: Uint8Array; key: string; nonce: string }>;
  decryptFile(ciphertext: Uint8Array, key: string, nonce: string): Promise<Uint8Array>;

  safetyNumber(a: PublicIdentity, b: PublicIdentity): { digits: string; groups: string[] };
  /** A random UUID (v4), for group chat IDs and client message IDs. */
  randomId(): string;
  /** The ID of the one direct-message chat these two people share. Starts with `dm-`; no other chat's ID does. */
  dmId(a: string, b: string): string;
  failureOf(error: unknown): CryptoFailure;
}
