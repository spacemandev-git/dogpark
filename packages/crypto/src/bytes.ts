/**
 * Byte helpers with no Buffer, TextEncoder or other host API, so they behave identically in
 * browsers, Bun and NativeScript: base64url, strict UTF-8, concatenation, framing and wiping.
 */

import { CryptoError } from './errors.ts';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_LOOKUP: Int16Array = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) table[B64.charCodeAt(i)] = i;
  return table;
})();

/** RFC 4648 §5 base64url, without padding. */
export function toBase64url(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64[n >> 18]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += B64[n >> 18]! + B64[(n >> 12) & 63]!;
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += B64[n >> 18]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]!;
  }
  return out;
}

/**
 * Strict base64url decoding: no padding, no whitespace, no standard-alphabet `+` or `/`, and the
 * unused trailing bits must be zero. Strictness means each byte string has exactly one encoding,
 * so an encoded value can be compared or used as an identifier safely.
 */
export function fromBase64url(text: string): Uint8Array {
  if (typeof text !== 'string') throw new CryptoError('InvalidFormat', 'Expected a base64url string.');
  if (text.length % 4 === 1) throw new CryptoError('InvalidFormat', 'Invalid base64url length.');
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const v = c < 128 ? B64_LOOKUP[c]! : -1;
    if (v < 0) throw new CryptoError('InvalidFormat', 'Invalid base64url character.');
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 0xff;
    }
    acc &= (1 << bits) - 1;
  }
  if (acc !== 0) throw new CryptoError('InvalidFormat', 'Non-canonical base64url encoding.');
  return out;
}

/** Decodes base64url and requires an exact length. */
export function fromBase64urlExact(text: string, length: number, what: string): Uint8Array {
  const bytes = fromBase64url(text);
  if (bytes.length !== length) throw new CryptoError('InvalidFormat', `${what} must be ${length} bytes.`);
  return bytes;
}

/** UTF-8 encoding. Lone surrogates become U+FFFD, as `TextEncoder` does. */
export function utf8Encode(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        c = 0x10000 + ((c - 0xd800) << 10) + (next - 0xdc00);
        i++;
      } else c = 0xfffd;
    } else if (c >= 0xdc00 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return Uint8Array.from(out);
}

/**
 * Strict UTF-8 decoding: rejects overlong forms, surrogates, code points above U+10FFFF and
 * truncated sequences instead of substituting U+FFFD, so tampered or foreign bytes are refused.
 */
export function utf8Decode(bytes: Uint8Array): string {
  let out = '';
  const bad = (): never => {
    throw new CryptoError('InvalidFormat', 'Invalid UTF-8.');
  };
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i]!;
    let c: number;
    let need: number;
    let min: number;
    if (b < 0x80) {
      c = b;
      need = 0;
      min = 0;
    } else if (b >= 0xc2 && b <= 0xdf) {
      c = b & 0x1f;
      need = 1;
      min = 0x80;
    } else if (b >= 0xe0 && b <= 0xef) {
      c = b & 0x0f;
      need = 2;
      min = 0x800;
    } else if (b >= 0xf0 && b <= 0xf4) {
      c = b & 0x07;
      need = 3;
      min = 0x10000;
    } else return bad();
    for (let k = 1; k <= need; k++) {
      const cont = bytes[i + k];
      if (cont === undefined || (cont & 0xc0) !== 0x80) bad();
      c = (c << 6) | (cont! & 0x3f);
    }
    if (c < min || c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff)) bad();
    out += String.fromCodePoint(c);
    i += need + 1;
  }
  return out;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const p of parts) length += p.length;
  const out = new Uint8Array(length);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** A 32-bit unsigned integer, big-endian. */
export function u32be(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new CryptoError('InvalidInput', 'Expected an integer from 0 to 2^32-1.');
  }
  return Uint8Array.of(value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

export function readU32be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0;
}

/**
 * A UTF-8 string prefixed with its byte length (u32, big-endian). Length-prefixing every
 * variable-length field is what makes a concatenation of fields unambiguous ("ab"+"c" ≠ "a"+"bc").
 */
export function lengthPrefixed(text: string): Uint8Array {
  const bytes = utf8Encode(text);
  return concatBytes(u32be(bytes.length), bytes);
}

/**
 * Overwrites key material with zeros.
 *
 * Limits, honestly: JavaScript gives no guarantee this removes every copy. Strings (such as a
 * base64url key or a passphrase) are immutable and cannot be wiped at all; the garbage collector
 * may have moved or copied a buffer before this runs; the libraries used here keep their own
 * short-lived internal copies; and nothing stops the OS from paging memory to disk. Wiping narrows
 * the window in which a key sits in memory. It is not a guarantee, and it is still worth doing.
 */
export function wipe(...buffers: (Uint8Array | null | undefined)[]): void {
  for (const b of buffers) b?.fill(0);
}

/** Constant-time check that every byte is zero. */
export function isAllZero(bytes: Uint8Array): boolean {
  let acc = 0;
  for (let i = 0; i < bytes.length; i++) acc |= bytes[i]!;
  return acc === 0;
}

export function assertBytes(value: unknown, length: number | null, what: string): asserts value is Uint8Array {
  if (!(value instanceof Uint8Array)) throw new CryptoError('InvalidInput', `${what} must be a Uint8Array.`);
  if (length !== null && value.length !== length) {
    throw new CryptoError('InvalidInput', `${what} must be ${length} bytes.`);
  }
}
