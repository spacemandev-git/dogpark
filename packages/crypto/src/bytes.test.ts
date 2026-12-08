/** Tests for the host-independent encoding helpers and the random source. */

import { afterEach, describe, expect, test } from 'bun:test';
import { fromBase64url, toBase64url, utf8Decode, utf8Encode, wipe } from './bytes.ts';
import { CryptoError } from './errors.ts';
import { padme } from './padding.ts';
import { randomBytes, setRandomSource } from './random.ts';
import { deterministicSource } from './test-helpers.ts';

describe('base64url', () => {
  test('RFC 4648 §10 vectors (url alphabet, no padding)', () => {
    const enc = new TextEncoder();
    const cases: [string, string][] = [['', ''], ['f', 'Zg'], ['fo', 'Zm8'], ['foo', 'Zm9v'], ['foob', 'Zm9vYg'], ['fooba', 'Zm9vYmE'], ['foobar', 'Zm9vYmFy']];
    for (const [plain, encoded] of cases) {
      expect(toBase64url(enc.encode(plain))).toBe(encoded);
      expect(fromBase64url(encoded)).toEqual(enc.encode(plain));
    }
    expect(toBase64url(Uint8Array.of(0xfb, 0xff, 0xbf))).toBe('-_-_');
  });

  test('round-trips every length up to 64', () => {
    for (let n = 0; n <= 64; n++) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 0xff);
      expect(fromBase64url(toBase64url(bytes))).toEqual(bytes);
    }
  });

  test('is strict', () => {
    for (const bad of ['Zg==', 'Z', 'Zh', 'Zm9=', 'a+b/', 'ab cd', 'Zm9\n']) {
      expect(() => fromBase64url(bad)).toThrow(CryptoError);
    }
  });
});

describe('UTF-8', () => {
  test('matches TextEncoder and TextDecoder on valid text', () => {
    const samples = ['', 'plain', 'café', '日本語', '🐕‍🦺 dog', '\u0000\u007f\u0080߿ࠀ￿', '\u{10ffff}'];
    for (const s of samples) {
      const bytes = utf8Encode(s);
      expect(bytes).toEqual(new TextEncoder().encode(s));
      expect(utf8Decode(bytes)).toBe(s);
    }
  });

  test('encodes lone surrogates as U+FFFD, like TextEncoder', () => {
    expect(utf8Encode('a\ud800b')).toEqual(new TextEncoder().encode('a\ud800b'));
    expect(utf8Encode('\udc00')).toEqual(Uint8Array.of(0xef, 0xbf, 0xbd));
  });

  test('refuses invalid UTF-8', () => {
    const bad = [[0x80], [0xc0, 0x80], [0xc1, 0xbf], [0xe0, 0x80, 0x80], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80], [0xe2, 0x82], [0xff]];
    for (const b of bad) expect(() => utf8Decode(Uint8Array.from(b))).toThrow(CryptoError);
  });
});

describe('wipe', () => {
  test('zeroes buffers', () => {
    const a = Uint8Array.of(1, 2, 3);
    const b = Uint8Array.of(4);
    wipe(a, null, b, undefined);
    expect(a).toEqual(new Uint8Array(3));
    expect(b).toEqual(new Uint8Array(1));
  });
});

describe('padme', () => {
  test('matches the published examples and never pads more than 12%', () => {
    expect(padme(9)).toBe(10);
    expect(padme(256)).toBe(256);
    expect(padme(257)).toBe(272);
    expect(padme(1000)).toBe(1024);
    for (let l = 3; l < 200_000; l += 97) {
      const p = padme(l);
      expect(p).toBeGreaterThanOrEqual(l);
      expect(p / l).toBeLessThan(1.12 + 1e-9 + (l < 100 ? 0.2 : 0));
      expect(padme(p)).toBe(p);
    }
  });
});

describe('random source', () => {
  afterEach(() => setRandomSource(null));

  test('defaults to crypto.getRandomValues and fills large requests', () => {
    const a = randomBytes(100_000);
    const b = randomBytes(100_000);
    expect(a.length).toBe(100_000);
    expect(a).not.toEqual(b);
    // The tail beyond the first 65536-byte slice was filled too.
    expect(a.subarray(65536).some((x) => x !== 0)).toBe(true);
  });

  test('a deterministic source can be injected and removed', () => {
    setRandomSource(deterministicSource('seed'));
    const first = randomBytes(32);
    setRandomSource(deterministicSource('seed'));
    expect(randomBytes(32)).toEqual(first);
    setRandomSource(null);
    expect(randomBytes(32)).not.toEqual(first);
  });

  test('refuses to run without a secure source, and never falls back', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
    try {
      expect(globalThis.crypto).toBeUndefined();
      let error: unknown;
      try {
        randomBytes(32);
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(CryptoError);
      expect((error as CryptoError).code).toBe('NoSecureRandom');
    } finally {
      Object.defineProperty(globalThis, 'crypto', original!);
    }
    expect(randomBytes(32).length).toBe(32);
  });

  test('refuses a source that writes nothing', () => {
    setRandomSource(() => {});
    expect(() => randomBytes(32)).toThrow('only zeros');
  });
});
