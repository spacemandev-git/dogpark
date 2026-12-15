/**
 * The site vouching for its members on the closed group host (`infra/groups/README.md`, "How the
 * site vouches for its members"): the site's own `did:web`, the DID document it serves at
 * `/.well-known/did.json`, the admission it signs for one member, and the one place both gateways
 * turn "not a founder" into "admitted, then try again".
 *
 * The key is `SITE_DID_PRIVATE_JWK`: one ES256 (P-256) private JWK, never the OAuth client's key.
 * Everything here is WebCrypto, so it runs the same under Bun and in tests; the reference it was
 * ported from is `scripts/atproto-dev/site-did.mjs`. Nothing here logs, and no error it throws
 * carries the key or a token.
 */

/** The only method an admission is for, and the `lxm` the host takes in one. */
export const ADMISSION_LXM = 'org.atgrp.internal.redeemAdmission';
/** How long an admission lasts. It is signed the moment it is redeemed and never stored. */
export const ADMISSION_TTL_SECONDS = 600;

/** The private half the site signs with, as `SITE_DID_PRIVATE_JWK` holds it. */
export interface SiteKey {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
  d: string;
}

/** P-256's group order. (r, s) and (r, n - s) both verify; atproto takes only s ≤ n/2. */
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

const B64URL = /^[A-Za-z0-9_-]+$/;

/**
 * `SITE_DID_PRIVATE_JWK` checked for shape. Throws a message naming the variable, never its value.
 * Accepts the one-line JWK `scripts/secrets.ts` makes (extra members such as `kid` are ignored).
 */
export function parseSiteKey(raw: string): SiteKey {
  let jwk: unknown;
  try {
    jwk = JSON.parse(raw);
  } catch {
    throw new Error('SITE_DID_PRIVATE_JWK is not JSON: it must be one ES256 private JWK on one line.');
  }
  const k = (jwk ?? {}) as Record<string, unknown>;
  const part = (name: string, bytes: number) =>
    typeof k[name] === 'string' && B64URL.test(k[name] as string) && Buffer.from(k[name] as string, 'base64url').length === bytes;
  if (k.kty !== 'EC' || k.crv !== 'P-256' || !part('x', 32) || !part('y', 32) || !part('d', 32)) {
    throw new Error('SITE_DID_PRIVATE_JWK must be an ES256 (P-256) private JWK with x, y and d.');
  }
  return { kty: 'EC', crv: 'P-256', x: k.x as string, y: k.y as string, d: k.d as string };
}

/** `https://dogpark.space` → `did:web:dogpark.space`; a port is written `%3A<port>`, as did:web says. */
export function siteDidFor(publicUrl: string): string {
  const url = new URL(publicUrl);
  return `did:web:${url.hostname}${url.port ? `%3A${url.port}` : ''}`;
}

/** The DID document at `/.well-known/did.json`: the site's DID and its key as the one `#atproto` Multikey. */
export function siteDidDocument(did: string, key: SiteKey) {
  return {
    '@context': ['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/multikey/v1'],
    id: did,
    verificationMethod: [{ id: `${did}#atproto`, type: 'Multikey', controller: did, publicKeyMultibase: p256Multibase(key) }],
  };
}

export interface AdmissionClaims {
  iss: string;
  aud: string;
  sub: string;
  lxm: string;
  iat: number;
  exp: number;
  jti: string;
}

/**
 * An admission for `sub`: a compact ES256 JWT shaped as service auth from the site (`iss`) to the
 * host (`aud`, its DID), for `redeemAdmission` only, lasting ten minutes, with a low-S signature.
 * `sub` must be the member the redeeming session belongs to; callers never take it from a request.
 */
export async function signAdmission(input: { key: SiteKey; iss: string; aud: string; sub: string; now: number }): Promise<string> {
  const iat = Math.floor(input.now / 1000);
  const claims: AdmissionClaims = {
    iss: input.iss,
    aud: input.aud,
    sub: input.sub,
    lxm: ADMISSION_LXM,
    iat,
    exp: iat + ADMISSION_TTL_SECONDS,
    jti: b64u(crypto.getRandomValues(new Uint8Array(16))),
  };
  const key = await crypto.subtle.importKey('jwk', { ...input.key }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signingInput = `${b64uJson({ alg: 'ES256', typ: 'JWT' })}.${b64uJson(claims)}`;
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(signingInput)));
  return `${signingInput}.${b64u(lowS(signature))}`;
}

/** Why `readAdmission` refused a token, in the host's own words where it has one. */
export type AdmissionRefusal = 'InvalidAdmission' | 'AdmissionForAnother';

/**
 * What the group host checks before it makes `caller` a founder on the site's word, for the
 * in-memory host and the tests: ES256 by the site's key with a low-S signature, from `iss`, to
 * `aud`, for `redeemAdmission`, unexpired, and about `caller`.
 */
export async function readAdmission(
  token: string,
  expect: { key: Pick<SiteKey, 'kty' | 'crv' | 'x' | 'y'>; iss: string; aud: string; caller: string; now: number },
): Promise<{ ok: true; claims: AdmissionClaims } | { ok: false; error: AdmissionRefusal }> {
  const invalid = { ok: false, error: 'InvalidAdmission' } as const;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every((p) => B64URL.test(p))) return invalid;
  const [head, body, sig] = parts as [string, string, string];
  let header: Record<string, unknown>;
  let claims: AdmissionClaims;
  try {
    header = JSON.parse(Buffer.from(head, 'base64url').toString('utf8')) as Record<string, unknown>;
    claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as AdmissionClaims;
  } catch {
    return invalid;
  }
  if (header.alg !== 'ES256') return invalid;
  const signature = new Uint8Array(Buffer.from(sig, 'base64url'));
  if (signature.length !== 64 || !isLowS(signature)) return invalid;
  const { kty, crv, x, y } = expect.key;
  const publicKey = await crypto.subtle.importKey('jwk', { kty, crv, x, y }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const verified = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, signature, new TextEncoder().encode(`${head}.${body}`));
  const seconds = Math.floor(expect.now / 1000);
  if (!verified || claims.iss !== expect.iss || claims.aud !== expect.aud || claims.lxm !== ADMISSION_LXM) return invalid;
  if (typeof claims.exp !== 'number' || claims.exp <= seconds || typeof claims.sub !== 'string') return invalid;
  if (claims.sub !== expect.caller) return { ok: false, error: 'AdmissionForAnother' };
  return { ok: true, claims };
}

/**
 * Starts something only a founder may start, vouching once if the host says the member is not one
 * yet: `attempt`, and if `notFounder` recognises its refusal and the site can vouch (`vouch` is
 * not null), `vouch` and `attempt` once more. A second refusal is the caller's to report. Members
 * already admitted, and operators, cost one call; a member is vouched for at most once per try.
 */
export async function asFounder<T>(attempt: () => Promise<T>, notFounder: (error: unknown) => boolean, vouch: (() => Promise<void>) | null): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!vouch || !notFounder(error)) throw error;
  }
  await vouch();
  return attempt();
}

// ----- Encodings ---------------------------------------------------------------------------------

/** Whether the s half of a 64-byte r‖s signature is in the lower half of the group order. */
export function isLowS(signature: Uint8Array): boolean {
  return BigInt(`0x${Buffer.from(signature.subarray(32)).toString('hex')}`) <= P256_N / 2n;
}

function lowS(signature: Uint8Array): Uint8Array {
  if (isLowS(signature)) return signature;
  const s = BigInt(`0x${Buffer.from(signature.subarray(32)).toString('hex')}`);
  const flipped = Buffer.from((P256_N - s).toString(16).padStart(64, '0'), 'hex');
  return Uint8Array.from([...signature.subarray(0, 32), ...flipped]);
}

/** The public key as a Multikey: multicodec p256-pub (0x80 0x24), the compressed point, base58btc. */
export function p256Multibase(key: Pick<SiteKey, 'x' | 'y'>): string {
  const x = Buffer.from(key.x, 'base64url');
  const y = Buffer.from(key.y, 'base64url');
  const compressed = [y[y.length - 1]! % 2 === 0 ? 0x02 : 0x03, ...x];
  return `z${base58btc(Uint8Array.from([0x80, 0x24, ...compressed]))}`;
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58btc(bytes: Uint8Array): string {
  let n = BigInt(`0x${Buffer.from(bytes).toString('hex') || '0'}`);
  let out = '';
  while (n > 0n) {
    out = BASE58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    out = `1${out}`;
  }
  return out;
}

const b64u = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const b64uJson = (value: unknown) => b64u(new TextEncoder().encode(JSON.stringify(value)));
