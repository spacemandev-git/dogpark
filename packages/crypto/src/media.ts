/**
 * Files in encrypted chats. Each file gets its own random 32-byte key and 24-byte nonce, which
 * travel inside the (encrypted) message as an `EncryptedMediaRef`; the media service stores only
 * the ciphertext. Two self-describing formats, told apart by their first byte:
 *
 *   0x01 single-shot:  0x01 ‖ XChaCha20-Poly1305(key, nonce, file, AAD = label ‖ 0x01)
 *        Peak memory ≈ 2 × file size (the plaintext and the ciphertext both in memory: 50 MB for a
 *        25 MB file). Fine for images and thumbnails.
 *
 *   0x02 chunked:      0x02 ‖ c_0 ‖ c_1 ‖ … ‖ c_last
 *        STREAM (Hoang, Reyhanitabar, Rogaway, Vizár, "Online Authenticated-Encryption and its
 *        Nonce-Reuse Misuse-Resistance", CRYPTO 2015) over XChaCha20-Poly1305:
 *        c_i = XChaCha20-Poly1305(key, nonce[0..19] ‖ u32be(i) ‖ lastFlag, chunk_i, AAD = label ‖ 0x02)
 *        with 64 KiB plaintext chunks, every chunk full except the last, and lastFlag = 1 only on
 *        the last, so truncating, reordering or extending the file fails. The work is split so it
 *        can yield to the UI between chunks; memory is still about 2 × file size because the
 *        whole file is passed in and returned as one buffer.
 *
 * `decryptMedia` reads either format. A key is used for exactly one file, so one nonce per key is
 * all that is needed.
 */

import { LIMITS } from '@dogpark/shared';
import { open, seal, AEAD_KEY_LENGTH, AEAD_NONCE_LENGTH, AEAD_TAG_LENGTH } from './aead.ts';
import { assertBytes, concatBytes, fromBase64urlExact, lengthPrefixed, toBase64url, u32be, wipe } from './bytes.ts';
import { CryptoError } from './errors.ts';
import { randomBytes } from './random.ts';

const LABEL = 'dogpark/media/v1';
const SINGLE = 0x01;
const CHUNKED = 0x02;
export const MEDIA_CHUNK_SIZE = 64 * 1024;
const SEALED_CHUNK = MEDIA_CHUNK_SIZE + AEAD_TAG_LENGTH;
/** Chunks (1 MiB) processed between yields to the event loop in the chunked forms. */
const YIELD_EVERY = 16;

export interface EncryptedMedia {
  /** What to upload. */
  ciphertext: Uint8Array;
  /** base64url, 32 bytes: `EncryptedMediaRef.key`. */
  key: string;
  /** base64url, 24 bytes: `EncryptedMediaRef.nonce`. */
  nonce: string;
}

export interface MediaProgress {
  /** Called with progress from 0 to 1. */
  onProgress?: (progress: number) => void;
}

function aad(mode: number): Uint8Array {
  return concatBytes(lengthPrefixed(LABEL), Uint8Array.of(mode));
}

function checkSize(bytes: Uint8Array): void {
  assertBytes(bytes, null, 'File');
  if (bytes.length > LIMITS.uploadHardMaxBytes) throw new CryptoError('InvalidInput', 'The file is too large to encrypt.');
}

function chunkNonce(nonce: Uint8Array, index: number, last: boolean): Uint8Array {
  const out = new Uint8Array(AEAD_NONCE_LENGTH);
  out.set(nonce.subarray(0, 19));
  out.set(u32be(index), 19);
  out[23] = last ? 1 : 0;
  return out;
}

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Encrypts a whole file in one AEAD call (format 0x01). */
export function encryptMedia(bytes: Uint8Array): EncryptedMedia {
  checkSize(bytes);
  const key = randomBytes(AEAD_KEY_LENGTH);
  const nonce = randomBytes(AEAD_NONCE_LENGTH);
  const ciphertext = new Uint8Array(1 + bytes.length + AEAD_TAG_LENGTH);
  ciphertext[0] = SINGLE;
  seal(key, nonce, bytes, aad(SINGLE), ciphertext.subarray(1));
  const out = { ciphertext, key: toBase64url(key), nonce: toBase64url(nonce) };
  wipe(key);
  return out;
}

/** Encrypts a file in 64 KiB chunks (format 0x02), yielding to the event loop as it goes. */
export async function encryptMediaChunked(bytes: Uint8Array, options?: MediaProgress): Promise<EncryptedMedia> {
  checkSize(bytes);
  const key = randomBytes(AEAD_KEY_LENGTH);
  const nonce = randomBytes(AEAD_NONCE_LENGTH);
  const count = Math.max(1, Math.ceil(bytes.length / MEDIA_CHUNK_SIZE));
  const ciphertext = new Uint8Array(1 + bytes.length + count * AEAD_TAG_LENGTH);
  ciphertext[0] = CHUNKED;
  const ad = aad(CHUNKED);
  try {
    for (let i = 0; i < count; i++) {
      const start = i * MEDIA_CHUNK_SIZE;
      const chunk = bytes.subarray(start, Math.min(bytes.length, start + MEDIA_CHUNK_SIZE));
      const at = 1 + i * SEALED_CHUNK;
      seal(key, chunkNonce(nonce, i, i === count - 1), chunk, ad, ciphertext.subarray(at, at + chunk.length + AEAD_TAG_LENGTH));
      if ((i + 1) % YIELD_EVERY === 0) {
        options?.onProgress?.((i + 1) / count);
        await yieldToEventLoop();
      }
    }
    options?.onProgress?.(1);
    return { ciphertext, key: toBase64url(key), nonce: toBase64url(nonce) };
  } finally {
    wipe(key);
  }
}

/**
 * Decrypts a file in either format with the key and nonce from its `EncryptedMediaRef`. Throws
 * `DecryptFailed` if any byte was altered, the file was truncated or extended, or the key is wrong.
 */
export async function decryptMedia(ciphertext: Uint8Array, keyText: string, nonceText: string, options?: MediaProgress): Promise<Uint8Array> {
  assertBytes(ciphertext, null, 'Ciphertext');
  const key = fromBase64urlExact(keyText, AEAD_KEY_LENGTH, 'Media key');
  const nonce = fromBase64urlExact(nonceText, AEAD_NONCE_LENGTH, 'Media nonce');
  try {
    if (ciphertext.length < 1 + AEAD_TAG_LENGTH) throw new CryptoError('InvalidFormat', 'Encrypted file is too short.');
    const mode = ciphertext[0];
    const body = ciphertext.subarray(1);
    if (mode === SINGLE) {
      const out = new Uint8Array(body.length - AEAD_TAG_LENGTH);
      open(key, nonce, body, aad(SINGLE), 'DecryptFailed', out);
      options?.onProgress?.(1);
      return out;
    }
    if (mode !== CHUNKED) throw new CryptoError('UnsupportedVersion', 'This file was encrypted by a newer version of Dog Park.');
    // Every chunk but the last is exactly SEALED_CHUNK bytes; the last is 16 to SEALED_CHUNK bytes.
    const full = Math.floor(body.length / SEALED_CHUNK);
    const rest = body.length % SEALED_CHUNK;
    if (rest !== 0 && rest < AEAD_TAG_LENGTH) throw new CryptoError('DecryptFailed', 'The encrypted file is damaged.');
    const count = rest === 0 ? full : full + 1;
    const out = new Uint8Array(body.length - count * AEAD_TAG_LENGTH);
    const ad = aad(CHUNKED);
    try {
      for (let i = 0; i < count; i++) {
        const sealed = body.subarray(i * SEALED_CHUNK, Math.min(body.length, (i + 1) * SEALED_CHUNK));
        const at = i * MEDIA_CHUNK_SIZE;
        open(key, chunkNonce(nonce, i, i === count - 1), sealed, ad, 'DecryptFailed', out.subarray(at, at + sealed.length - AEAD_TAG_LENGTH));
        if ((i + 1) % YIELD_EVERY === 0) {
          options?.onProgress?.((i + 1) / count);
          await yieldToEventLoop();
        }
      }
    } catch (error) {
      // Never hand back a partly decrypted file.
      wipe(out);
      throw error;
    }
    options?.onProgress?.(1);
    return out;
  } finally {
    wipe(key);
  }
}
