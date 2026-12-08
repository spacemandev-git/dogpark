/**
 * XChaCha20-Poly1305 (draft-irtf-cfrg-xchacha-03 over RFC 8439 ChaCha20-Poly1305), wrapped so
 * every failure becomes a typed `CryptoError` and no partial plaintext ever escapes.
 */

import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { CryptoError, type CryptoErrorCode } from './errors.ts';

export const AEAD_KEY_LENGTH = 32;
export const AEAD_NONCE_LENGTH = 24;
export const AEAD_TAG_LENGTH = 16;

export function seal(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, aad: Uint8Array, output?: Uint8Array): Uint8Array {
  return xchacha20poly1305(key, nonce, aad).encrypt(plaintext, output);
}

export function open(
  key: Uint8Array,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
  aad: Uint8Array,
  failure: CryptoErrorCode = 'DecryptFailed',
  output?: Uint8Array,
): Uint8Array {
  if (ciphertext.length < AEAD_TAG_LENGTH) throw new CryptoError('InvalidFormat', 'Ciphertext is too short.');
  try {
    return xchacha20poly1305(key, nonce, aad).decrypt(ciphertext, output);
  } catch {
    // noble checks the tag before decrypting, so a failed open has written no plaintext; clear a
    // caller-supplied buffer anyway so that stays true whatever the library does internally.
    output?.fill(0);
    throw new CryptoError(failure, failure === 'WrongPassphrase' ? 'Wrong passphrase.' : 'Could not decrypt: the data is damaged or was not meant for this key.');
  }
}
