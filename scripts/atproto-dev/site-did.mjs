// The site's own atproto identity, as the group host needs it to take the site's word that a
// member may start groups: the site's did:web, the DID document it serves at
// /.well-known/did.json, and the admission JWT it signs for one member. A reference for the site's
// implementation and the code the local network (network.mjs) and vouch.ts run. Plain JavaScript
// with WebCrypto only, so Node (the network) and Bun (the scripts) load the same file.
//
// The key is ES256 (P-256), held as a private JWK like OAUTH_PRIVATE_JWK but never the same key:
// SITE_DID_PRIVATE_JWK. infra/groups/README.md, "How the site vouches for its members", is the
// specification this follows.

/** The method an admission is for, and the only `lxm` the host takes in one. */
export const ADMISSION_LXM = 'org.atgrp.internal.redeemAdmission';
/** How long an admission lasts. The host's documentation has apps make them last ten minutes. */
export const ADMISSION_TTL_SECONDS = 600;

/** `https://test.dogpark.space` -> `did:web:test.dogpark.space`; a port is written `%3A<port>`. */
export function didForOrigin(origin) {
  const url = new URL(origin);
  return `did:web:${url.hostname}${url.port ? `%3A${url.port}` : ''}`;
}

/** A fresh ES256 private JWK on one line, with a `kid`. */
export async function newPrivateJwk() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const kid = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })))));
  return JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d, kid, alg: 'ES256', use: 'sig' });
}

/** The DID document the site serves at /.well-known/did.json: one `#atproto` Multikey. */
export function didDocument(did, privateJwk) {
  return {
    '@context': ['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/multikey/v1'],
    id: did,
    verificationMethod: [{ id: `${did}#atproto`, type: 'Multikey', controller: did, publicKeyMultibase: p256Multibase(privateJwk) }],
  };
}

/**
 * The admission the group host redeems for `sub`: a compact JWT shaped as service auth, from the
 * site (`iss`) to the host (`aud`, its DID) for redeemAdmission (`lxm`), lasting ten minutes.
 */
export async function signAdmission({ privateJwk, iss, aud, sub, now = Date.now(), ttl = ADMISSION_TTL_SECONDS, lxm = ADMISSION_LXM }) {
  const iat = Math.floor(now / 1000);
  const claims = { iss, aud, sub, lxm, iat, exp: iat + ttl, jti: base64url(crypto.getRandomValues(new Uint8Array(16))) };
  return signJwt(privateJwk, claims);
}

/** `claims` as a compact ES256 JWT, with a low-S signature (atproto refuses a high-S one). */
export async function signJwt(privateJwk, claims) {
  const jwk = typeof privateJwk === 'string' ? JSON.parse(privateJwk) : privateJwk;
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const encode = (value) => base64url(new TextEncoder().encode(JSON.stringify(value)));
  const input = `${encode({ alg: 'ES256', typ: 'JWT' })}.${encode(claims)}`;
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(input)));
  return `${input}.${base64url(lowS(signature))}`;
}

// ----- Encodings ---------------------------------------------------------------------------------

// P-256's group order. A signature (r, s) and (r, n - s) are both valid; atproto takes only the
// one whose s is in the lower half, and WebCrypto may return either.
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

function lowS(signature) {
  const s = BigInt(`0x${Buffer.from(signature.slice(32)).toString('hex')}`);
  if (s <= P256_N / 2n) return signature;
  const flipped = (P256_N - s).toString(16).padStart(64, '0');
  return Uint8Array.from([...signature.slice(0, 32), ...Buffer.from(flipped, 'hex')]);
}

/** The public half of a P-256 JWK as a Multikey: multicodec p256-pub (0x1200), compressed, base58btc. */
export function p256Multibase(privateJwk) {
  const jwk = typeof privateJwk === 'string' ? JSON.parse(privateJwk) : privateJwk;
  const x = Buffer.from(jwk.x, 'base64url');
  const y = Buffer.from(jwk.y, 'base64url');
  const compressed = Uint8Array.from([y[y.length - 1] % 2 === 0 ? 0x02 : 0x03, ...x]);
  return `z${base58btc(Uint8Array.from([0x80, 0x24, ...compressed]))}`;
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58btc(bytes) {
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

function base64url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}
