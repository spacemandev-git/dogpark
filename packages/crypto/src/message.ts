/**
 * Chat messages and chat titles, encrypted under the chat key of an epoch.
 *
 * Message (stored as the `nonce` and `ciphertext` columns of `chat_message`):
 *   plaintext = frame(v1, canonical JSON of the ChatPayload), padded with Padmé, at least 256 bytes
 *   AAD       = "dogpark/chat-message/v1" ‖ chatId ‖ epoch ‖ senderDid       (length-prefixed)
 *   ct        = XChaCha20-Poly1305(chatKey, random 24-byte nonce, plaintext, AAD)
 *
 * Title (stored as `chat.title`, one string):
 *   plaintext = frame(v1, UTF-8 title), padded with Padmé, at least 128 bytes
 *   AAD       = "dogpark/chat-title/v1" ‖ chatId ‖ epoch
 *   title     = base64url(nonce ‖ XChaCha20-Poly1305(chatKey, nonce, plaintext, AAD))
 *
 * The AAD binds each ciphertext to its chat, epoch and (for messages) sender, so the server cannot
 * move a ciphertext into another chat, another epoch or under another sender's name. The distinct
 * labels keep a title from being accepted as a message and the reverse.
 */

import { LIMITS, type ChatPayload } from '@dogpark/shared';
import { open, seal, AEAD_NONCE_LENGTH, AEAD_TAG_LENGTH } from './aead.ts';
import { assertBytes, concatBytes, fromBase64url, fromBase64urlExact, lengthPrefixed, toBase64url, u32be, utf8Decode, utf8Encode, wipe } from './bytes.ts';
import { CryptoError } from './errors.ts';
import { frame, padme, unframe } from './padding.ts';
import { canonicalJson, PAYLOAD_MAX_BYTES, validateChatPayload } from './payload.ts';
import { randomBytes } from './random.ts';
import { checkEpoch, checkId, CHAT_KEY_LENGTH } from './wrap.ts';

const VERSION = 0x01;
const MESSAGE_LABEL = 'dogpark/chat-message/v1';
const TITLE_LABEL = 'dogpark/chat-title/v1';
const MESSAGE_MIN_FRAME = 256;
const TITLE_MIN_FRAME = 128;
/** base64url length of the largest legitimate message ciphertext, checked before decoding to bound work. */
const MESSAGE_MAX_CHARS = Math.ceil(((padme(PAYLOAD_MAX_BYTES + 5) + AEAD_TAG_LENGTH) * 4) / 3);

export interface MessageContext {
  chatKey: Uint8Array;
  chatId: string;
  epoch: number;
  /** DID of the sender: the person encrypting, or the row's `senderDid` when decrypting. */
  senderDid: string;
}

export interface EncryptedMessage {
  /** base64url, 24 bytes. */
  nonce: string;
  /** base64url. */
  ciphertext: string;
}

function messageAad(ctx: MessageContext): Uint8Array {
  assertBytes(ctx.chatKey, CHAT_KEY_LENGTH, 'Chat key');
  checkId(ctx.chatId, 'Chat ID');
  checkEpoch(ctx.epoch);
  checkId(ctx.senderDid, 'Sender DID');
  return concatBytes(lengthPrefixed(MESSAGE_LABEL), lengthPrefixed(ctx.chatId), u32be(ctx.epoch), lengthPrefixed(ctx.senderDid));
}

/** Validates and encrypts a payload. Throws `InvalidPayload` for a payload that would be refused on the other side. */
export function encryptMessage(payload: ChatPayload, ctx: MessageContext): EncryptedMessage {
  const aad = messageAad(ctx);
  const json = utf8Encode(canonicalJson(validateChatPayload(payload)));
  if (json.length > PAYLOAD_MAX_BYTES) throw new CryptoError('InvalidPayload', 'The message is too large.');
  const plaintext = frame(VERSION, json, MESSAGE_MIN_FRAME);
  const nonce = randomBytes(AEAD_NONCE_LENGTH);
  const ciphertext = seal(ctx.chatKey, nonce, plaintext, aad);
  wipe(plaintext, json);
  return { nonce: toBase64url(nonce), ciphertext: toBase64url(ciphertext) };
}

/**
 * Decrypts and validates a message. Throws `DecryptFailed` for a wrong key or context or any
 * altered byte, `InvalidPayload` for a payload that is not a sane `ChatPayload`.
 */
export function decryptMessage(message: EncryptedMessage, ctx: MessageContext): ChatPayload {
  const aad = messageAad(ctx);
  const nonce = fromBase64urlExact(message.nonce, AEAD_NONCE_LENGTH, 'Message nonce');
  // Bound work before decrypting: the largest legitimate frame plus the tag.
  if (typeof message.ciphertext !== 'string' || message.ciphertext.length > MESSAGE_MAX_CHARS) {
    throw new CryptoError('InvalidFormat', 'Message ciphertext is too large.');
  }
  const ciphertext = fromBase64url(message.ciphertext);
  if (ciphertext.length < MESSAGE_MIN_FRAME + AEAD_TAG_LENGTH) throw new CryptoError('InvalidFormat', 'Message ciphertext is too short.');
  const plaintext = open(ctx.chatKey, nonce, ciphertext, aad);
  try {
    const json = unframe(VERSION, plaintext, MESSAGE_MIN_FRAME);
    if (json.length > PAYLOAD_MAX_BYTES) throw new CryptoError('InvalidPayload', 'The message is too large.');
    let parsed: unknown;
    try {
      parsed = JSON.parse(utf8Decode(json));
    } catch {
      throw new CryptoError('InvalidPayload', 'The message is not valid JSON.');
    }
    return validateChatPayload(parsed);
  } finally {
    wipe(plaintext);
  }
}

export interface TitleContext {
  chatKey: Uint8Array;
  chatId: string;
  epoch: number;
}

function titleAad(ctx: TitleContext): Uint8Array {
  assertBytes(ctx.chatKey, CHAT_KEY_LENGTH, 'Chat key');
  checkId(ctx.chatId, 'Chat ID');
  checkEpoch(ctx.epoch);
  return concatBytes(lengthPrefixed(TITLE_LABEL), lengthPrefixed(ctx.chatId), u32be(ctx.epoch));
}

function checkTitle(title: unknown): string {
  if (typeof title !== 'string') throw new CryptoError('InvalidPayload', 'The chat name is invalid.');
  if (title.length > LIMITS.chatTitleMax * 2 || [...title].length > LIMITS.chatTitleMax) {
    throw new CryptoError('InvalidPayload', `Chat names are at most ${LIMITS.chatTitleMax} characters.`);
  }
  return title;
}

/** Encrypts a group chat's title (may be empty) under the epoch's chat key. */
export function encryptTitle(title: string, ctx: TitleContext): string {
  const aad = titleAad(ctx);
  const plaintext = frame(VERSION, utf8Encode(checkTitle(title)), TITLE_MIN_FRAME);
  const nonce = randomBytes(AEAD_NONCE_LENGTH);
  const out = toBase64url(concatBytes(nonce, seal(ctx.chatKey, nonce, plaintext, aad)));
  wipe(plaintext);
  return out;
}

/** Decrypts `chat.title`. A DM's empty title column is not a ciphertext: do not pass it here. */
export function decryptTitle(encrypted: string, ctx: TitleContext): string {
  const aad = titleAad(ctx);
  if (typeof encrypted !== 'string' || encrypted.length > 2048) throw new CryptoError('InvalidFormat', 'Encrypted title is malformed.');
  const bytes = fromBase64url(encrypted);
  if (bytes.length < AEAD_NONCE_LENGTH + TITLE_MIN_FRAME + AEAD_TAG_LENGTH) throw new CryptoError('InvalidFormat', 'Encrypted title is too short.');
  const plaintext = open(ctx.chatKey, bytes.subarray(0, AEAD_NONCE_LENGTH), bytes.subarray(AEAD_NONCE_LENGTH), aad);
  try {
    let title: string;
    try {
      title = utf8Decode(unframe(VERSION, plaintext, TITLE_MIN_FRAME));
    } catch (error) {
      if (error instanceof CryptoError && error.code === 'UnsupportedVersion') throw error;
      throw new CryptoError('InvalidPayload', 'The chat name is invalid.');
    }
    return checkTitle(title);
  } finally {
    wipe(plaintext);
  }
}
