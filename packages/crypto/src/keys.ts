/**
 * Identity keys: one X25519 key pair per person (RFC 7748), and the Diffie-Hellman step every
 * other construction here builds on, with low-order points refused.
 */

import { x25519 } from '@noble/curves/ed25519.js';
import { assertBytes, fromBase64urlExact, isAllZero, toBase64url } from './bytes.ts';
import { CryptoError } from './errors.ts';
import { randomBytes } from './random.ts';

export const KEY_LENGTH = 32;

export interface KeyPair {
  /** X25519 public key, 32 bytes. Published as `user.e2eePublicKey` (base64url). */
  publicKey: Uint8Array;
  /** X25519 private key, 32 bytes. Never leaves the device except inside a `KeyBackup`. */
  secretKey: Uint8Array;
}

/** A fresh identity key pair. The secret is 32 random bytes; X25519 clamps it when used. */
export function generateKeyPair(): KeyPair {
  const secretKey = randomBytes(KEY_LENGTH);
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
}

/** Recomputes the key pair from a stored secret key. */
export function keyPairFromSecretKey(secretKey: Uint8Array): KeyPair {
  assertBytes(secretKey, KEY_LENGTH, 'Secret key');
  return { secretKey: secretKey.slice(), publicKey: x25519.getPublicKey(secretKey) };
}

export function encodePublicKey(publicKey: Uint8Array): string {
  assertBytes(publicKey, KEY_LENGTH, 'Public key');
  return toBase64url(publicKey);
}

/**
 * Decodes and checks a published public key. Throws `InvalidFormat` for a malformed value and
 * `LowOrderKey` for a point whose shared secret would be predictable.
 */
export function decodePublicKey(text: string): Uint8Array {
  const key = fromBase64urlExact(text, KEY_LENGTH, 'Public key');
  assertNotLowOrder(key);
  return key;
}

// Any clamped scalar is a multiple of the cofactor 8, so multiplying it by a point of order 1, 2,
// 4 or 8 always gives the all-zero output, and by any other point never does. One fixed scalar
// therefore detects exactly the low-order inputs.
const PROBE_SCALAR = new Uint8Array(KEY_LENGTH).fill(0x55);

export function assertNotLowOrder(publicKey: Uint8Array): void {
  assertBytes(publicKey, KEY_LENGTH, 'Public key');
  let out: Uint8Array;
  try {
    out = x25519.getSharedSecret(PROBE_SCALAR, publicKey);
  } catch {
    throw new CryptoError('LowOrderKey', 'This public key is not usable (low-order point).');
  }
  if (isAllZero(out)) throw new CryptoError('LowOrderKey', 'This public key is not usable (low-order point).');
}

/**
 * X25519(secretKey, publicKey) per RFC 7748 §5, refusing the all-zero output that low-order
 * public keys produce (RFC 7748 §6.1 allows and recommends this check).
 */
export function diffieHellman(secretKey: Uint8Array, publicKey: Uint8Array): Uint8Array {
  assertBytes(secretKey, KEY_LENGTH, 'Secret key');
  assertBytes(publicKey, KEY_LENGTH, 'Public key');
  let shared: Uint8Array;
  try {
    shared = x25519.getSharedSecret(secretKey, publicKey);
  } catch {
    throw new CryptoError('LowOrderKey', 'This public key is not usable (low-order point).');
  }
  if (isAllZero(shared)) throw new CryptoError('LowOrderKey', 'This public key is not usable (low-order point).');
  return shared;
}
