/**
 * Key backup: the identity private key encrypted under a key derived from the person's recovery
 * passphrase, stored by the server as a `KeyBackup` so a new device can restore it.
 *
 * Construction: key = scrypt(NFKC(passphrase), salt, N, r, p, 32) (RFC 7914), then
 * XChaCha20-Poly1305(key, random nonce, secretKey, AAD = label ‖ N ‖ r ‖ p ‖ salt).
 * The cost parameters live in the backup so they can be raised later without breaking old ones.
 */

import { scrypt, scryptAsync } from '@noble/hashes/scrypt.js';
import type { KeyBackup } from '@dogpark/shared';
import { open, seal, AEAD_NONCE_LENGTH } from './aead.ts';
import { assertBytes, concatBytes, fromBase64url, fromBase64urlExact, lengthPrefixed, toBase64url, u32be, wipe } from './bytes.ts';
import { CryptoError } from './errors.ts';
import { keyPairFromSecretKey, KEY_LENGTH, type KeyPair } from './keys.ts';
import { checkPassphrase, passphraseBytes } from './passphrase.ts';
import { randomBytes } from './random.ts';

export interface ScryptParams {
  /** CPU/memory cost, a power of two. Memory used is 128 · N · r bytes. */
  n: number;
  r: number;
  p: number;
}

/**
 * N = 2^16, r = 8, p = 1: 64 MiB of memory. Measured on an Apple-silicon Mac: 66 ms in Bun,
 * 81 ms in Node, and 4.9 s in Node with `--jitless`, which is how a browser runs JavaScript with
 * its JIT off (Safari in iOS Lockdown Mode); a phone without a JIT can take 5–15 s, so use the
 * async variant and show progress. 2^17 (the OWASP minimum for scrypt) took 9.9 s jitless on the
 * same Mac, too slow there. Backups store their parameters, so this can be raised later.
 */
export const DEFAULT_SCRYPT_PARAMS: Readonly<ScryptParams> = Object.freeze({ n: 2 ** 16, r: 8, p: 1 });

// Bounds for parameters read from a backup, which the server could have altered: too low would
// let anyone (including the server) brute-force faster; too high would exhaust a phone's memory.
const MIN_N = 2 ** 15;
const MAX_N = 2 ** 20;
const MAX_MEMORY = 256 * 1024 * 1024;
// Memory alone does not bound the time: p multiplies the work without adding to it. 2^20 is twice
// the default (N·r·p = 2^19), room to raise N once, and no more than a phone can finish.
const MAX_WORK = 2 ** 20;
const SALT_LENGTH = 16;
const LABEL = 'dogpark/key-backup/v1';

function checkParams(params: ScryptParams): void {
  const { n, r, p } = params;
  const valid =
    Number.isInteger(n) && Number.isInteger(r) && Number.isInteger(p) &&
    n >= MIN_N && n <= MAX_N && (n & (n - 1)) === 0 &&
    r >= 1 && r <= 32 && p >= 1 && p <= 16 &&
    128 * n * r <= MAX_MEMORY && n * r * p <= MAX_WORK;
  if (!valid) throw new CryptoError('InvalidFormat', 'The key backup has unsupported scrypt parameters.');
}

function associatedData(params: ScryptParams, salt: Uint8Array): Uint8Array {
  return concatBytes(lengthPrefixed(LABEL), u32be(params.n), u32be(params.r), u32be(params.p), salt);
}

export interface BackupOptions {
  params?: ScryptParams;
  /** Async variants only: called with progress from 0 to 1 while scrypt runs. */
  onProgress?: (progress: number) => void;
}

function prepare(secretKey: Uint8Array, passphrase: string, options: BackupOptions | undefined) {
  assertBytes(secretKey, KEY_LENGTH, 'Secret key');
  const check = checkPassphrase(passphrase);
  if (!check.ok) throw new CryptoError('WeakPassphrase', check.message);
  const params = { ...(options?.params ?? DEFAULT_SCRYPT_PARAMS) };
  checkParams(params);
  return { params, salt: randomBytes(SALT_LENGTH), nonce: randomBytes(AEAD_NONCE_LENGTH), password: passphraseBytes(passphrase) };
}

function finish(secretKey: Uint8Array, prepared: ReturnType<typeof prepare>, key: Uint8Array): KeyBackup {
  const { params, salt, nonce, password } = prepared;
  try {
    const ciphertext = seal(key, nonce, secretKey, associatedData(params, salt));
    return { v: 1, kdf: 'scrypt', n: params.n, r: params.r, p: params.p, salt: toBase64url(salt), nonce: toBase64url(nonce), ciphertext: toBase64url(ciphertext) };
  } finally {
    wipe(key, password);
  }
}

/** Creates a backup synchronously. Blocks the thread for the whole scrypt run; prefer the async form in a UI. */
export function createKeyBackup(secretKey: Uint8Array, passphrase: string, options?: BackupOptions): KeyBackup {
  const prepared = prepare(secretKey, passphrase, options);
  const { params, salt, password } = prepared;
  return finish(secretKey, prepared, scrypt(password, salt, { N: params.n, r: params.r, p: params.p, dkLen: 32, maxmem: MAX_MEMORY + 1024 * 1024 }));
}

/** Creates a backup, yielding to the event loop about every 10 ms so the UI stays responsive. */
export async function createKeyBackupAsync(secretKey: Uint8Array, passphrase: string, options?: BackupOptions): Promise<KeyBackup> {
  const prepared = prepare(secretKey, passphrase, options);
  const { params, salt, password } = prepared;
  const key = await scryptAsync(password, salt, {
    N: params.n, r: params.r, p: params.p, dkLen: 32, maxmem: MAX_MEMORY + 1024 * 1024, asyncTick: 10,
    ...(options?.onProgress ? { onProgress: options.onProgress } : {}),
  });
  return finish(secretKey, prepared, key);
}

interface ParsedBackup {
  params: ScryptParams;
  salt: Uint8Array;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}

/** Validates a backup's shape (from the server, so untrusted) before any work is spent on it. */
export function parseKeyBackup(value: unknown): ParsedBackup {
  let backup = value;
  if (typeof backup === 'string') {
    if (backup.length > 4096) throw new CryptoError('InvalidFormat', 'The key backup is too large.');
    try {
      backup = JSON.parse(backup);
    } catch {
      throw new CryptoError('InvalidFormat', 'The key backup is not valid JSON.');
    }
  }
  if (typeof backup !== 'object' || backup === null) throw new CryptoError('InvalidFormat', 'The key backup is malformed.');
  const b = backup as Record<string, unknown>;
  if (b.v !== 1) throw new CryptoError('UnsupportedVersion', 'This key backup was made by a newer version of Dog Park.');
  if (b.kdf !== 'scrypt') throw new CryptoError('UnsupportedVersion', 'This key backup uses an unknown key derivation.');
  if (typeof b.salt !== 'string' || typeof b.nonce !== 'string' || typeof b.ciphertext !== 'string') {
    throw new CryptoError('InvalidFormat', 'The key backup is malformed.');
  }
  const params = { n: b.n as number, r: b.r as number, p: b.p as number };
  checkParams(params);
  const salt = fromBase64url(b.salt);
  if (salt.length < SALT_LENGTH || salt.length > 64) throw new CryptoError('InvalidFormat', 'The key backup salt has the wrong length.');
  return {
    params,
    salt,
    nonce: fromBase64urlExact(b.nonce, AEAD_NONCE_LENGTH, 'Backup nonce'),
    ciphertext: fromBase64urlExact(b.ciphertext, KEY_LENGTH + 16, 'Backup ciphertext'),
  };
}

function openBackup(parsed: ParsedBackup, key: Uint8Array, password: Uint8Array): KeyPair {
  try {
    const secretKey = open(key, parsed.nonce, parsed.ciphertext, associatedData(parsed.params, parsed.salt), 'WrongPassphrase');
    const pair = keyPairFromSecretKey(secretKey);
    wipe(secretKey);
    return pair;
  } finally {
    wipe(key, password);
  }
}

/**
 * Opens a backup (a `KeyBackup` object or its JSON string). Throws `WrongPassphrase` if the
 * passphrase is wrong, which cannot be told apart from a backup that was altered.
 * The caller should check that the restored public key equals the one published for this person.
 */
export function restoreKeyBackup(backup: unknown, passphrase: string): KeyPair {
  const parsed = parseKeyBackup(backup);
  const password = passphraseBytes(passphrase);
  const { n, r, p } = parsed.params;
  return openBackup(parsed, scrypt(password, parsed.salt, { N: n, r, p, dkLen: 32, maxmem: MAX_MEMORY + 1024 * 1024 }), password);
}

/** `restoreKeyBackup`, yielding to the event loop while scrypt runs. */
export async function restoreKeyBackupAsync(backup: unknown, passphrase: string, options?: Pick<BackupOptions, 'onProgress'>): Promise<KeyPair> {
  const parsed = parseKeyBackup(backup);
  const password = passphraseBytes(passphrase);
  const { n, r, p } = parsed.params;
  const key = await scryptAsync(password, parsed.salt, {
    N: n, r, p, dkLen: 32, maxmem: MAX_MEMORY + 1024 * 1024, asyncTick: 10,
    ...(options?.onProgress ? { onProgress: options.onProgress } : {}),
  });
  return openBackup(parsed, key, password);
}
