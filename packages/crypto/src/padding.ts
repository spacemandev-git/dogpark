/**
 * Length hiding for messages and titles. The plaintext is framed as
 *   version (1 byte) ‖ content length (u32 big-endian) ‖ content ‖ zero bytes
 * and the frame is padded with Padmé (Nikitin et al., "Reducing Metadata Leakage from Encrypted
 * Files and Communication with PURBs", PETS 2019): sizes round up to a value whose low bits are
 * zero, which leaks O(log log L) bits of the length for at most about 12% overhead. A minimum
 * frame size hides the length of short messages completely.
 */

import { concatBytes, readU32be, u32be } from './bytes.ts';
import { CryptoError } from './errors.ts';

/** Padmé padded length for `length` (≥ 1). */
export function padme(length: number): number {
  if (length <= 2) return length;
  const e = Math.floor(Math.log2(length));
  const s = Math.floor(Math.log2(e)) + 1;
  const lastBits = e - s;
  const mask = 2 ** lastBits - 1;
  return Math.floor((length + mask) / (mask + 1)) * (mask + 1);
}

const HEADER = 5;

export function frame(version: number, content: Uint8Array, minimum: number): Uint8Array {
  const length = Math.max(minimum, padme(HEADER + content.length));
  const out = new Uint8Array(length);
  out.set(concatBytes(Uint8Array.of(version), u32be(content.length), content));
  return out;
}

/** Reverses `frame`, refusing a wrong version, an impossible length, or non-zero padding. */
export function unframe(version: number, framed: Uint8Array, minimum: number): Uint8Array {
  if (framed.length < HEADER) throw new CryptoError('InvalidPayload', 'Decrypted data is too short.');
  if (framed[0] !== version) throw new CryptoError('UnsupportedVersion', 'This message was written by a newer version of Dog Park.');
  const length = readU32be(framed, 1);
  if (length > framed.length - HEADER) throw new CryptoError('InvalidPayload', 'Decrypted data has an invalid length.');
  if (framed.length !== Math.max(minimum, padme(HEADER + length))) throw new CryptoError('InvalidPayload', 'Decrypted data has invalid padding.');
  let acc = 0;
  for (let i = HEADER + length; i < framed.length; i++) acc |= framed[i]!;
  if (acc !== 0) throw new CryptoError('InvalidPayload', 'Decrypted data has invalid padding.');
  return framed.subarray(HEADER, HEADER + length);
}
