/** Binds the engine's `ChatCrypto` interface to `@dogpark/crypto`. */

import {
  CryptoError,
  createKeyBackupAsync,
  decodePublicKey,
  decryptMedia,
  decryptMessage,
  decryptTitle,
  dmChatId,
  encodePublicKey,
  encryptMedia,
  encryptMediaChunked,
  encryptMessage,
  encryptTitle,
  epochLink,
  fromBase64url,
  generateChatKey,
  generateKeyPair,
  keyPairFromSecretKey,
  membersDigest,
  randomBytes,
  restoreKeyBackupAsync,
  safetyNumber,
  sameBytes,
  checkPassphrase,
  toBase64url,
  unwrapChatKey,
  wrapChatKey,
  wrapChatKeyForMembers,
  type KeyPair,
  type ScryptParams,
} from '@dogpark/crypto';
import type { ChatCrypto, CryptoFailure, Identity } from './crypto.ts';

/** Files above this are encrypted in chunks so the UI thread gets to breathe. */
const CHUNKED_ABOVE = 1024 * 1024;

export interface CryptoAdapterOptions {
  /** scrypt cost for new backups. Leave unset in apps; tests lower it to stay fast. */
  scrypt?: ScryptParams;
}

function keyPairOf(identity: Identity): KeyPair {
  return keyPairFromSecretKey(fromBase64url(identity.secretKey));
}

export function createChatCrypto(options: CryptoAdapterOptions = {}): ChatCrypto {
  return {
    generateIdentity() {
      const pair = generateKeyPair();
      return { publicKey: encodePublicKey(pair.publicKey), secretKey: toBase64url(pair.secretKey) };
    },
    publicKeyOf(secretKey) {
      return encodePublicKey(keyPairFromSecretKey(fromBase64url(secretKey)).publicKey);
    },
    checkPassphrase(passphrase) {
      const check = checkPassphrase(passphrase);
      return { ok: check.ok, message: check.message };
    },
    createBackup(secretKey, passphrase, onProgress) {
      return createKeyBackupAsync(fromBase64url(secretKey), passphrase, {
        ...(options.scrypt ? { params: options.scrypt } : {}),
        ...(onProgress ? { onProgress } : {}),
      });
    },
    async restoreBackup(backup, passphrase, onProgress) {
      const pair = await restoreKeyBackupAsync(backup, passphrase, onProgress ? { onProgress } : undefined);
      return toBase64url(pair.secretKey);
    },
    newChatKey() {
      return generateChatKey();
    },
    wrapForMembers(chatKey, wrapper, members, ctx, previousKey) {
      return wrapChatKeyForMembers(chatKey, keyPairOf(wrapper), wrapper.did, members, { chatId: ctx.chatId, epoch: ctx.epoch, previousKey });
    },
    unwrap(wrappedKey, me, wrapper, ctx) {
      const opened = unwrapChatKey(wrappedKey, keyPairOf(me), decodePublicKey(wrapper.publicKey), {
        chatId: ctx.chatId,
        epoch: ctx.epoch,
        wrapperDid: wrapper.did,
        recipientDid: me.did,
      });
      return { key: opened.chatKey, members: toBase64url(opened.members), link: toBase64url(opened.link) };
    },
    sealForKeeping(opened, me, ctx) {
      const pair = keyPairOf(me);
      return wrapChatKey(
        opened.key,
        pair,
        pair.publicKey,
        { chatId: ctx.chatId, epoch: ctx.epoch, wrapperDid: me.did, recipientDid: me.did },
        { members: fromBase64url(opened.members), link: fromBase64url(opened.link) },
      );
    },
    membersDigest(dids) {
      return toBase64url(membersDigest(dids));
    },
    linksTo(link, previousKey, ctx) {
      try {
        return sameBytes(fromBase64url(link), epochLink(previousKey, ctx));
      } catch {
        return false;
      }
    },
    encryptMessage(payload, chatKey, ctx) {
      return encryptMessage(payload, { chatKey, chatId: ctx.chatId, epoch: ctx.epoch, senderDid: ctx.senderDid });
    },
    decryptMessage(message, chatKey, ctx) {
      return decryptMessage(message, { chatKey, chatId: ctx.chatId, epoch: ctx.epoch, senderDid: ctx.senderDid });
    },
    encryptTitle(title, chatKey, ctx) {
      return encryptTitle(title, { chatKey, chatId: ctx.chatId, epoch: ctx.epoch });
    },
    decryptTitle(title, chatKey, ctx) {
      return decryptTitle(title, { chatKey, chatId: ctx.chatId, epoch: ctx.epoch });
    },
    async encryptFile(bytes, onProgress) {
      if (bytes.length > CHUNKED_ABOVE) return encryptMediaChunked(bytes, onProgress ? { onProgress } : undefined);
      const out = encryptMedia(bytes);
      onProgress?.(1);
      return out;
    },
    decryptFile(ciphertext, key, nonce) {
      return decryptMedia(ciphertext, key, nonce);
    },
    safetyNumber(a, b) {
      return safetyNumber({ did: a.did, publicKey: decodePublicKey(a.publicKey) }, { did: b.did, publicKey: decodePublicKey(b.publicKey) });
    },
    randomId() {
      const b = randomBytes(16);
      b[6] = (b[6]! & 0x0f) | 0x40;
      b[8] = (b[8]! & 0x3f) | 0x80;
      const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    },
    dmId(a, b) {
      return dmChatId(a, b);
    },
    failureOf(error): CryptoFailure {
      if (!(error instanceof CryptoError)) return 'other';
      switch (error.code) {
        case 'WrongPassphrase':
          return 'wrongPassphrase';
        case 'WeakPassphrase':
          return 'weakPassphrase';
        case 'DecryptFailed':
        case 'InvalidFormat':
        case 'UnsupportedVersion':
          return 'decryptFailed';
        case 'InvalidPayload':
          return 'invalidPayload';
        case 'LowOrderKey':
          return 'badKey';
        default:
          return 'other';
      }
    },
  };
}
