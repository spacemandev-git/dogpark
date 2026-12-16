/**
 * Checks the token a member's account server signed for this home (docs/federation.md, "Session"):
 * `com.atproto.server.getServiceAuth`'s JWT, signed with the key in the member's DID document. The
 * member's signature is what counts, never the app's word: a token names one home (`aud`), one
 * call (`lxm`), lives a few minutes and is good once.
 *
 * ES256K (secp256k1, what account servers use) and ES256 (P-256) are taken, each only with a low-S
 * signature, so one signature cannot be turned into a second valid one. A key comes from the
 * DID document's `#atproto` method; when the signature does not match, the document is asked again
 * once, without the resolver's cache, in case the member's key was rotated.
 */

import { createHash } from 'node:crypto';
import { p256 } from '@noble/curves/nist.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { isDid } from '@dogpark/shared';

/** A DID document as the resolver hands it back: untrusted, read with care. */
export type ResolveDid = (did: string, options: { fresh: boolean }) => Promise<unknown>;

/** The longest a token may still have to live: getServiceAuth's own limit for a bound call. */
export const TOKEN_LIFE_MAX_MS = 5 * 60_000;
/** Clocks of two servers may disagree a little. */
const SKEW_MS = 30_000;

export class TokenRefused extends Error {
  override readonly name = 'TokenRefused';
}

export interface CheckedToken {
  did: string;
  /** What makes it good once: its `jti`, or its hash when it has none. */
  once: string;
  expiresAt: number;
  /** The member's DID document, for the account server's host. */
  document: Record<string, unknown>;
}

function refuse(why: string): never {
  throw new TokenRefused(why);
}

function base64urlJson(part: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    // Refused below.
  }
  return refuse('the token is not readable');
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** base58btc, as multibase `z` uses it. Null for anything that is not. */
export function base58Decode(text: string): Uint8Array | null {
  if (text.length === 0 || text.length > 256) return null;
  let value = 0n;
  for (const char of text) {
    const digit = BASE58.indexOf(char);
    if (digit < 0) return null;
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (value > 0n) {
    bytes.unshift(Number(value & 0xffn));
    value >>= 8n;
  }
  for (const char of text) {
    if (char !== '1') break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

export type KeyCurve = 'k256' | 'p256';

/** The `#atproto` key of a DID document, as its curve and its public key bytes. Null when there is none usable. */
export function atprotoKey(document: Record<string, unknown>, did: string): { curve: KeyCurve; key: Uint8Array } | null {
  const methods = Array.isArray(document.verificationMethod) ? document.verificationMethod : [];
  for (const raw of methods) {
    if (!raw || typeof raw !== 'object') continue;
    const method = raw as Record<string, unknown>;
    if (method.id !== '#atproto' && method.id !== `${did}#atproto`) continue;
    const multibase = method.publicKeyMultibase;
    if (typeof multibase !== 'string' || !multibase.startsWith('z')) return null;
    const bytes = base58Decode(multibase.slice(1));
    if (!bytes) return null;
    if (method.type === 'Multikey') {
      // Multicodec prefixes: secp256k1-pub 0xe7 0x01, p256-pub 0x80 0x24.
      if (bytes[0] === 0xe7 && bytes[1] === 0x01) return { curve: 'k256', key: bytes.slice(2) };
      if (bytes[0] === 0x80 && bytes[1] === 0x24) return { curve: 'p256', key: bytes.slice(2) };
      return null;
    }
    // Older documents name the curve in the type and carry the key bare.
    if (method.type === 'EcdsaSecp256k1VerificationKey2019') return { curve: 'k256', key: bytes };
    if (method.type === 'EcdsaSecp256r1VerificationKey2019') return { curve: 'p256', key: bytes };
    return null;
  }
  return null;
}

/** The host of the account server a DID document names (`#atproto_pds`), lowercased, or null. */
export function accountServerHost(document: Record<string, unknown>): string | null {
  const services = Array.isArray(document.service) ? document.service : [];
  for (const raw of services) {
    if (!raw || typeof raw !== 'object') continue;
    const service = raw as Record<string, unknown>;
    if (typeof service.id !== 'string' || !service.id.endsWith('#atproto_pds') || typeof service.serviceEndpoint !== 'string') continue;
    try {
      return new URL(service.serviceEndpoint).hostname.toLowerCase();
    } catch {
      return null;
    }
  }
  return null;
}

function verifies(curve: KeyCurve, key: Uint8Array, signature: Uint8Array, signed: Uint8Array): boolean {
  try {
    // Both hash the signed bytes with SHA-256 first, as JWT's ES256 and ES256K do.
    return (curve === 'k256' ? secp256k1 : p256).verify(signature, signed, key, { lowS: true });
  } catch {
    return false;
  }
}

/**
 * The member a service-auth token speaks for, once every rule holds, or a `TokenRefused` saying
 * which did not (for the log; the caller is told only that it was refused).
 */
export async function checkServiceAuth(
  token: string,
  expect: { audience: string; lxm: string; now: number; resolveDid: ResolveDid },
): Promise<CheckedToken> {
  if (token.length > 4096) refuse('the token is too long');
  const parts = token.split('.');
  if (parts.length !== 3) refuse('the token is not a JWT');
  const [head, body, sig] = parts as [string, string, string];
  const header = base64urlJson(head);
  const claims = base64urlJson(body);
  const curve: KeyCurve = header.alg === 'ES256K' ? 'k256' : header.alg === 'ES256' ? 'p256' : refuse(`the token is signed with ${String(header.alg)}`);

  const did = claims.iss;
  // A bare DID: `did#service` would be a service speaking for itself, not the member.
  if (typeof did !== 'string' || !isDid(did) || did.includes('#')) refuse('the token names no member');
  if (claims.aud !== expect.audience) refuse('the token is for another server');
  if (claims.lxm !== expect.lxm) refuse('the token is for another call');
  const exp = typeof claims.exp === 'number' ? claims.exp * 1000 : NaN;
  if (!Number.isFinite(exp) || exp <= expect.now - SKEW_MS) refuse('the token has expired');
  if (exp > expect.now + TOKEN_LIFE_MAX_MS + SKEW_MS) refuse('the token lives too long');

  const signature = Buffer.from(sig, 'base64url');
  if (signature.length !== 64) refuse('the signature is not one');
  const signed = new TextEncoder().encode(`${head}.${body}`);

  let document: Record<string, unknown> | null = null;
  let good = false;
  for (const fresh of [false, true]) {
    const raw: unknown = await expect.resolveDid(did, { fresh }).catch(() => null);
    document = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    if (!document || document.id !== did) continue;
    const key = atprotoKey(document, did);
    // A key of the other curve than the header names is refused: the header picks nothing.
    if (key && key.curve === curve && verifies(curve, key.key, signature, signed)) {
      good = true;
      break;
    }
  }
  if (!good || !document) refuse('the signature is not the member’s');

  const jti = typeof claims.jti === 'string' && claims.jti.length > 0 && claims.jti.length <= 256 ? claims.jti : null;
  // The signed text, not the whole token: one signature can be written in more than one base64url
  // text (the last character's spare bits), and each would otherwise count as a new token.
  const once = `${did} ${jti ?? createHash('sha256').update(`${head}.${body}`).digest('base64url')}`;
  return { did, once, expiresAt: exp, document: document! };
}
