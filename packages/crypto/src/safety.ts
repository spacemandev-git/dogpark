/**
 * Safety numbers: a 60-digit code two people compare (in person or over another channel) to
 * check that each holds the other's real public key, so the server has not substituted its own.
 *
 * Construction: Signal's NumericFingerprint, version 0 (libsignal), with the raw 32-byte X25519
 * key in place of Signal's 33-byte type-prefixed key and the person's DID as the stable identifier:
 *   h = SHA-512(0x0000 ‖ publicKey ‖ UTF-8(did)); repeat 5200 times: h = SHA-512(h ‖ publicKey)
 *   half = the first 30 bytes of h as six 5-byte big-endian integers, each mod 100000, 5 digits
 * The two 30-digit halves are sorted and joined, so both people see the same number.
 */

import { sha512 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8Encode } from './bytes.ts';
import { checkId } from './wrap.ts';
import { assertNotLowOrder } from './keys.ts';

const ITERATIONS = 5200;

export interface SafetyNumber {
  /** 60 digits. */
  digits: string;
  /** The same digits in twelve groups of five, for display. */
  groups: string[];
}

function half(publicKey: Uint8Array, did: string): string {
  assertNotLowOrder(publicKey);
  checkId(did, 'DID');
  let h = sha512(concatBytes(Uint8Array.of(0, 0), publicKey, utf8Encode(did)));
  for (let i = 0; i < ITERATIONS; i++) h = sha512(concatBytes(h, publicKey));
  let out = '';
  for (let i = 0; i < 30; i += 5) {
    // 5 bytes = 40 bits: exact in a double, so plain arithmetic is safe here.
    const n = h[i]! * 2 ** 32 + h[i + 1]! * 2 ** 24 + h[i + 2]! * 2 ** 16 + h[i + 3]! * 2 ** 8 + h[i + 4]!;
    out += String(n % 100000).padStart(5, '0');
  }
  return out;
}

/** The safety number for two people. The same whichever order they are passed in. */
export function safetyNumber(a: { did: string; publicKey: Uint8Array }, b: { did: string; publicKey: Uint8Array }): SafetyNumber {
  const halves = [half(a.publicKey, a.did), half(b.publicKey, b.did)].sort();
  const digits = halves.join('');
  const groups: string[] = [];
  for (let i = 0; i < digits.length; i += 5) groups.push(digits.slice(i, i + 5));
  return { digits, groups };
}
