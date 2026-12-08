/**
 * Sealing a chat key to a member's public key, and opening it.
 *
 * Construction (one-pass authenticated key agreement, the same DH pairing as HPKE's
 * DHKEM AuthEncap, RFC 9180 §4.1, fed into plain HKDF rather than HPKE's labeled HKDF):
 *
 *   e        = fresh X25519 key pair
 *   ikm      = X25519(e.secret, R) ‖ X25519(S.secret, R)       R = recipient, S = wrapper's identity key
 *   salt     = e.public ‖ R ‖ S
 *   info     = "dogpark/chat-key-wrap/v2" ‖ chatId ‖ epoch ‖ wrapperDid ‖ recipientDid   (length-prefixed)
 *   k        = HKDF-SHA256(ikm, salt, info, 32)                 (RFC 5869)
 *   sealed   = chatKey ‖ members ‖ link
 *   wrapped  = 0x02 ‖ e.public ‖ nonce ‖ XChaCha20-Poly1305(k, nonce, sealed, AAD = info)
 *
 * The second DH term authenticates the wrapper: only someone holding S's private key can produce
 * a wrapped key that opens with S's public key. Without it (a plain anonymous "sealed box"),
 * whoever controls the `chat_key` rows, the server included, could hand a member a chat key of
 * its own choosing and then read everything that member sends.
 *
 * Knowing who sealed a key is not enough: the server also decides which rows a member is shown,
 * and anyone can publish a key pair and seal with it. So the wrapper states two more things, which
 * travel inside the seal and are what the client checks before it trusts the key:
 *
 *   members  = SHA-256 over the DIDs the key was sealed for (`membersDigest`), to compare with the
 *              people the chat shows. A key made for anyone else is not this chat's key.
 *   link     = HKDF-SHA256(previous epoch's chat key, info = label ‖ chatId ‖ epoch)
 *              (`epochLink`), which only someone who held the previous key can compute. A device
 *              that holds the previous key refuses a next one that does not carry it.
 */

import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { open, seal, AEAD_NONCE_LENGTH, AEAD_TAG_LENGTH } from './aead.ts';
import { assertBytes, concatBytes, fromBase64url, lengthPrefixed, toBase64url, u32be, wipe } from './bytes.ts';
import { CryptoError } from './errors.ts';
import { assertNotLowOrder, diffieHellman, generateKeyPair, KEY_LENGTH, type KeyPair } from './keys.ts';
import { randomBytes } from './random.ts';

export const CHAT_KEY_LENGTH = 32;
const VERSION = 0x02;
const LABEL = 'dogpark/chat-key-wrap/v2';
const MEMBERS_LABEL = 'dogpark/chat-members/v1';
const LINK_LABEL = 'dogpark/chat-epoch-link/v1';
const DM_LABEL = 'dogpark/dm-chat/v1';
/** Length of `members` and of `link`. */
export const BINDING_LENGTH = 32;
const SEALED_LENGTH = CHAT_KEY_LENGTH + 2 * BINDING_LENGTH;
/** 1 + 32 + 24 + 96 + 16 = 169 bytes, 226 base64url characters. */
export const WRAPPED_KEY_LENGTH = 1 + KEY_LENGTH + AEAD_NONCE_LENGTH + SEALED_LENGTH + AEAD_TAG_LENGTH;

/** A new random chat key for one (chat, epoch). */
export function generateChatKey(): Uint8Array {
  return randomBytes(CHAT_KEY_LENGTH);
}

export function checkEpoch(epoch: number): void {
  if (!Number.isInteger(epoch) || epoch < 1 || epoch > 0xffffffff) throw new CryptoError('InvalidInput', 'Epoch must be a positive integer.');
}

export function checkId(value: string, what: string): void {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) {
    throw new CryptoError('InvalidInput', `${what} must be a non-empty string.`);
  }
}

/** What the wrapper states about a chat key, sealed in with it. */
export interface KeyBinding {
  /** `membersDigest` of the DIDs the key was sealed for. */
  members: Uint8Array;
  /** `epochLink` from the previous epoch's key. */
  link: Uint8Array;
}

export interface OpenedChatKey extends KeyBinding {
  chatKey: Uint8Array;
}

/**
 * A digest of a chat's member list: the same for the same set of DIDs in any order. DIDs are
 * compared by code unit, so every runtime sorts them alike.
 */
export function membersDigest(dids: readonly string[]): Uint8Array {
  const sorted = [...dids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (let i = 0; i < sorted.length; i++) {
    checkId(sorted[i]!, 'Member DID');
    if (i > 0 && sorted[i] === sorted[i - 1]) throw new CryptoError('InvalidInput', `Member ${sorted[i]} is listed twice.`);
  }
  return sha256(concatBytes(lengthPrefixed(MEMBERS_LABEL), u32be(sorted.length), ...sorted.map(lengthPrefixed)));
}

/**
 * The value that ties an epoch's key to the one before it. `previousKey` is null for a chat's first
 * epoch, whose link is all zeros and is never checked.
 */
export function epochLink(previousKey: Uint8Array | null, chat: { chatId: string; epoch: number }): Uint8Array {
  checkId(chat.chatId, 'Chat ID');
  checkEpoch(chat.epoch);
  if (!previousKey) return new Uint8Array(BINDING_LENGTH);
  assertBytes(previousKey, CHAT_KEY_LENGTH, 'Previous chat key');
  return hkdf(sha256, previousKey, undefined, concatBytes(lengthPrefixed(LINK_LABEL), lengthPrefixed(chat.chatId), u32be(chat.epoch)), BINDING_LENGTH);
}

/** How the ID of a direct-message chat starts. No other chat's ID may. */
export const DM_CHAT_PREFIX = 'dm-';

/**
 * The ID of the one direct-message chat two people share. Every key is bound to its chat's ID,
 * so a chat with this ID can only ever be between these two: a client that works the ID out for
 * itself needs nobody's word for who is in the chat.
 */
export function dmChatId(a: string, b: string): string {
  checkId(a, 'Member DID');
  checkId(b, 'Member DID');
  if (a === b) throw new CryptoError('InvalidInput', 'A direct message is between two people.');
  const [low, high] = a < b ? [a, b] : [b, a];
  const digest = sha256(concatBytes(lengthPrefixed(DM_LABEL), lengthPrefixed(low!), lengthPrefixed(high!)));
  let hex = '';
  for (const byte of digest.subarray(0, 20)) hex += byte.toString(16).padStart(2, '0');
  return DM_CHAT_PREFIX + hex;
}

/** Compares two digests or links without stopping at the first difference. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export interface WrapContext {
  chatId: string;
  epoch: number;
  /** DID of the person wrapping (the `wrappedBy` column). */
  wrapperDid: string;
  /** DID of the person the key is for (the `recipientDid` column). */
  recipientDid: string;
}

function info(ctx: WrapContext): Uint8Array {
  checkId(ctx.chatId, 'Chat ID');
  checkEpoch(ctx.epoch);
  checkId(ctx.wrapperDid, 'Wrapper DID');
  checkId(ctx.recipientDid, 'Recipient DID');
  return concatBytes(lengthPrefixed(LABEL), lengthPrefixed(ctx.chatId), u32be(ctx.epoch), lengthPrefixed(ctx.wrapperDid), lengthPrefixed(ctx.recipientDid));
}

function deriveWrapKey(dh1: Uint8Array, dh2: Uint8Array, ephemeralPublic: Uint8Array, recipientPublic: Uint8Array, wrapperPublic: Uint8Array, infoBytes: Uint8Array): Uint8Array {
  const ikm = concatBytes(dh1, dh2);
  try {
    return hkdf(sha256, ikm, concatBytes(ephemeralPublic, recipientPublic, wrapperPublic), infoBytes, 32);
  } finally {
    wipe(ikm, dh1, dh2);
  }
}

/**
 * Seals `chatKey` and what the wrapper states about it to `recipientPublicKey`, authenticated as
 * `wrapper`. Throws `LowOrderKey` for an unusable recipient key.
 */
export function wrapChatKey(chatKey: Uint8Array, wrapper: KeyPair, recipientPublicKey: Uint8Array, ctx: WrapContext, binding: KeyBinding): string {
  assertBytes(chatKey, CHAT_KEY_LENGTH, 'Chat key');
  assertBytes(binding.members, BINDING_LENGTH, 'Members digest');
  assertBytes(binding.link, BINDING_LENGTH, 'Epoch link');
  assertNotLowOrder(recipientPublicKey);
  const infoBytes = info(ctx);
  const ephemeral = generateKeyPair();
  const key = deriveWrapKey(
    diffieHellman(ephemeral.secretKey, recipientPublicKey),
    diffieHellman(wrapper.secretKey, recipientPublicKey),
    ephemeral.publicKey, recipientPublicKey, wrapper.publicKey, infoBytes,
  );
  wipe(ephemeral.secretKey);
  const sealed = concatBytes(chatKey, binding.members, binding.link);
  try {
    const nonce = randomBytes(AEAD_NONCE_LENGTH);
    return toBase64url(concatBytes(Uint8Array.of(VERSION), ephemeral.publicKey, nonce, seal(key, nonce, sealed, infoBytes)));
  } finally {
    wipe(key, sealed);
  }
}

/**
 * Opens a wrapped chat key with the recipient's key pair and the wrapper's published public key.
 * Throws `DecryptFailed` if the key was not sealed to this recipient, by this wrapper, for this
 * chat and epoch, or was altered.
 */
export function unwrapChatKey(wrapped: string, recipient: KeyPair, wrapperPublicKey: Uint8Array, ctx: WrapContext): OpenedChatKey {
  const bytes = fromBase64url(wrapped);
  if (bytes.length === 0) throw new CryptoError('InvalidFormat', 'Wrapped key is empty.');
  if (bytes[0] !== VERSION) throw new CryptoError('UnsupportedVersion', 'This chat key was sealed by a different version of Dog Park.');
  if (bytes.length !== WRAPPED_KEY_LENGTH) throw new CryptoError('InvalidFormat', 'Wrapped key has the wrong length.');
  const infoBytes = info(ctx);
  const ephemeralPublic = bytes.subarray(1, 1 + KEY_LENGTH);
  const nonce = bytes.subarray(1 + KEY_LENGTH, 1 + KEY_LENGTH + AEAD_NONCE_LENGTH);
  const sealed = bytes.subarray(1 + KEY_LENGTH + AEAD_NONCE_LENGTH);
  const key = deriveWrapKey(
    diffieHellman(recipient.secretKey, ephemeralPublic),
    diffieHellman(recipient.secretKey, wrapperPublicKey),
    ephemeralPublic, recipient.publicKey, wrapperPublicKey, infoBytes,
  );
  try {
    const opened = open(key, nonce, sealed, infoBytes);
    const out = {
      chatKey: opened.slice(0, CHAT_KEY_LENGTH),
      members: opened.slice(CHAT_KEY_LENGTH, CHAT_KEY_LENGTH + BINDING_LENGTH),
      link: opened.slice(CHAT_KEY_LENGTH + BINDING_LENGTH),
    };
    wipe(opened);
    return out;
  } finally {
    wipe(key);
  }
}

export interface ChatMember {
  did: string;
  /** The member's published X25519 public key, base64url (`user.e2eePublicKey`). */
  publicKey: string;
}

/**
 * Seals one chat key to every member, for `create_chat`, `add_chat_members`, `remove_chat_member`
 * and `rekey_chat` (whose `keys` argument this returns). Include the wrapper themselves. The key is
 * bound to exactly these members and, through `previousKey`, to the epoch before it (null for a new
 * chat). Throws on the first unusable public key, naming the member, rather than leaving someone out.
 */
export function wrapChatKeyForMembers(
  chatKey: Uint8Array,
  wrapper: KeyPair,
  wrapperDid: string,
  members: readonly ChatMember[],
  chat: { chatId: string; epoch: number; previousKey: Uint8Array | null },
): { did: string; wrappedKey: string }[] {
  const seen = new Set<string>();
  const ctx = { chatId: chat.chatId, epoch: chat.epoch };
  const usable = members.map((m) => {
    if (seen.has(m.did)) throw new CryptoError('InvalidInput', `Member ${m.did} is listed twice.`);
    seen.add(m.did);
    let publicKey: Uint8Array;
    try {
      publicKey = fromBase64url(m.publicKey);
      if (publicKey.length !== KEY_LENGTH) throw new CryptoError('InvalidFormat', 'Public key must be 32 bytes.');
      assertNotLowOrder(publicKey);
    } catch (error) {
      const code = error instanceof CryptoError ? error.code : 'InvalidFormat';
      throw new CryptoError(code, `Member ${m.did} has no usable encryption key.`);
    }
    return { did: m.did, publicKey };
  });
  const binding = { members: membersDigest(usable.map((m) => m.did)), link: epochLink(chat.previousKey, ctx) };
  return usable.map((m) => ({ did: m.did, wrappedKey: wrapChatKey(chatKey, wrapper, m.publicKey, { ...ctx, wrapperDid, recipientDid: m.did }, binding) }));
}
