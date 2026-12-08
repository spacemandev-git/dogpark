/**
 * The package's single source of randomness. It defaults to `globalThis.crypto.getRandomValues`
 * and can be replaced (a native module on a platform without it, or a deterministic source in
 * tests). With neither, it throws: there is deliberately no fallback to `Math.random`.
 */

import { CryptoError } from './errors.ts';

/** Fills `out` entirely with cryptographically secure random bytes. */
export type RandomSource = (out: Uint8Array) => void;

let installed: RandomSource | null = null;

/**
 * Replaces the random source for every function in this package, or restores the default with
 * `null`. Only install a source that is cryptographically secure; a deterministic source is for
 * tests and makes every key and nonce predictable.
 */
export function setRandomSource(source: RandomSource | null): void {
  installed = source;
}

// getRandomValues refuses requests over 65536 bytes (WebCrypto spec), so fill in slices.
const MAX_REQUEST = 65536;

function platformSource(): RandomSource {
  const c = (globalThis as { crypto?: { getRandomValues?: unknown } }).crypto;
  const getRandomValues = c?.getRandomValues;
  if (typeof getRandomValues !== 'function') {
    throw new CryptoError(
      'NoSecureRandom',
      'No secure random number generator is available (globalThis.crypto.getRandomValues is missing). Install one with setRandomSource.',
    );
  }
  return (out) => {
    for (let i = 0; i < out.length; i += MAX_REQUEST) {
      getRandomValues.call(c, out.subarray(i, Math.min(out.length, i + MAX_REQUEST)));
    }
  };
}

/** `length` fresh random bytes from the installed or platform source. */
export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length < 0) throw new CryptoError('InvalidInput', 'Invalid random length.');
  const out = new Uint8Array(length);
  (installed ?? platformSource())(out);
  // A source that returns without writing (a broken polyfill) would yield all-zero keys. Sixteen
  // or more zero bytes from a real generator has probability 2^-128, so treat it as that failure.
  if (length >= 16) {
    let acc = 0;
    for (let i = 0; i < length; i++) acc |= out[i]!;
    if (acc === 0) throw new CryptoError('NoSecureRandom', 'The random number generator returned only zeros.');
  }
  return out;
}
