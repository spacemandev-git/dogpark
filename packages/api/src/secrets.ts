/**
 * `Secrets`: keyed helpers derived from `Config.appSecret`. Every purpose gets its own HMAC key and
 * its own AES-256-GCM key, derived with HKDF-SHA256, so a value made for one purpose (a ticket, a
 * one-time code, an OAuth session) can never be passed off as another.
 */

import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Secrets } from './context.ts';

const SEAL_VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

// Node's `Buffer` typings and TypeScript's generic `Uint8Array` disagree under @types/node 26, so
// bytes are kept as plain `Uint8Array` copies throughout.
const u8 = (bytes: ArrayLike<number> | ArrayBuffer): Uint8Array<ArrayBuffer> => new Uint8Array(bytes as ArrayLike<number>);
const utf8 = (text: string) => new TextEncoder().encode(text);

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function b64u(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('base64url');
}

function fromB64u(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  return u8(Buffer.from(value, 'base64url'));
}

/** `now` is injectable so tests can move token expiry. */
export function createSecrets(appSecret: string, now: () => number = Date.now): Secrets {
  const master = fromB64u(appSecret.trim());
  if (!master || master.length < 16) throw new Error('APP_SECRET must be at least 16 bytes of base64url.');

  const keys = new Map<string, Uint8Array<ArrayBuffer>>();
  const keyFor = (use: 'hmac' | 'seal', purpose: string): Uint8Array<ArrayBuffer> => {
    const name = `${use}:${purpose}`;
    let key = keys.get(name);
    if (!key) {
      key = u8(hkdfSync('sha256', master, 'dogpark-social', `dogpark/${name}`, 32));
      keys.set(name, key);
    }
    return key;
  };

  const sign = (purpose: string, payload: string) =>
    createHmac('sha256', keyFor('hmac', purpose)).update(payload).digest('base64url');

  const verify = (purpose: string, payload: string, signature: string) => {
    const expected = utf8(sign(purpose, payload));
    const given = utf8(typeof signature === 'string' ? signature : '');
    return expected.length === given.length && timingSafeEqual(expected, given);
  };

  return {
    sign,
    verify,

    async seal(purpose, plaintext) {
      const iv = u8(randomBytes(IV_BYTES));
      const cipher = createCipheriv('aes-256-gcm', keyFor('seal', purpose), iv);
      // The purpose is bound as associated data as well as through the key.
      cipher.setAAD(utf8(purpose));
      const body = concat(u8(cipher.update(utf8(plaintext))), u8(cipher.final()));
      return `${SEAL_VERSION}.${b64u(concat(iv, body, u8(cipher.getAuthTag())))}`;
    },

    async open(purpose, sealed) {
      if (typeof sealed !== 'string' || !sealed.startsWith(`${SEAL_VERSION}.`)) return null;
      const raw = fromB64u(sealed.slice(SEAL_VERSION.length + 1));
      if (!raw || raw.length < IV_BYTES + TAG_BYTES) return null;
      try {
        const decipher = createDecipheriv('aes-256-gcm', keyFor('seal', purpose), raw.slice(0, IV_BYTES));
        decipher.setAAD(utf8(purpose));
        decipher.setAuthTag(raw.slice(raw.length - TAG_BYTES));
        const plain = concat(u8(decipher.update(raw.slice(IV_BYTES, raw.length - TAG_BYTES))), u8(decipher.final()));
        return new TextDecoder().decode(plain);
      } catch {
        return null;
      }
    },

    randomToken(bytes = 32) {
      return b64u(u8(randomBytes(bytes)));
    },

    hash(value) {
      return createHash('sha256').update(value).digest('hex');
    },

    issueToken(purpose, claims, ttlMs) {
      const payload = b64u(utf8(JSON.stringify({ ...claims, exp: now() + ttlMs })));
      return `${payload}.${sign(purpose, payload)}`;
    },

    readToken<T>(purpose: string, token: string): T | null {
      if (typeof token !== 'string' || token.length > 4096) return null;
      const dot = token.indexOf('.');
      if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
      const payload = token.slice(0, dot);
      if (!verify(purpose, payload, token.slice(dot + 1))) return null;
      try {
        const bytes = fromB64u(payload);
        const claims = JSON.parse(bytes ? new TextDecoder().decode(bytes) : '') as unknown;
        if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return null;
        const exp = (claims as { exp?: unknown }).exp;
        if (typeof exp !== 'number' || exp < now()) return null;
        return claims as T;
      } catch {
        return null;
      }
    },
  };
}
