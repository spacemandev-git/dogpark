/**
 * DPoP proofs for the group host's tokens (`getGroupAuth`): an ES256 key per token, proofs bound to
 * the token's hash, and the host's rotating nonce, retried once when the host asks for a new one.
 * The OAuth client does the same for PDS sessions; this covers the host's own token, which no OAuth
 * library issues.
 */

import { createHash, randomBytes } from 'node:crypto';
import { SignJWT, exportJWK, generateKeyPair, type CryptoKey, type JWK } from 'jose';
import type { FetchHandler } from './xrpc.ts';

const b64u = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

export class DpopProver {
  private nonce: string | undefined;

  private constructor(
    private readonly privateKey: CryptoKey,
    private readonly jwk: JWK,
  ) {}

  static async create(): Promise<DpopProver> {
    const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
    const { kty, crv, x, y } = await exportJWK(publicKey);
    return new DpopProver(privateKey, { kty, crv, x, y });
  }

  async proof(method: string, url: string, token?: string): Promise<string> {
    const at = new URL(url);
    const claims: Record<string, unknown> = {
      jti: b64u(new Uint8Array(randomBytes(12))),
      htm: method,
      htu: `${at.origin}${at.pathname}`,
    };
    if (this.nonce) claims.nonce = this.nonce;
    if (token) claims.ath = b64u(new Uint8Array(createHash('sha256').update(token).digest()));
    return new SignJWT(claims)
      .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: this.jwk })
      .setIssuedAt()
      .sign(this.privateKey);
  }

  /**
   * A fetch handler against `origin` that proves each request, with `authorization` (a service-auth
   * bearer for `getGroupAuth`, or `DPoP <token>` afterwards), resending once with a fresh nonce.
   */
  handler(origin: string, authorization: () => string, token?: string, fetchImpl: typeof fetch = fetch): FetchHandler {
    return async (path, init) => {
      const url = new URL(path, origin).href;
      const send = async () => {
        const headers = new Headers(init.headers);
        headers.set('authorization', authorization());
        headers.set('dpop', await this.proof(init.method ?? 'GET', url, token));
        const res = await fetchImpl(url, { ...init, headers });
        this.nonce = res.headers.get('dpop-nonce') ?? this.nonce;
        return res;
      };
      const res = await send();
      if (res.status !== 400 && res.status !== 401) return res;
      // The host names a stale nonce in `WWW-Authenticate` (401) or in the body (400).
      if (res.headers.get('www-authenticate')?.includes('use_dpop_nonce')) return send();
      const body = (await res.clone().json().catch(() => null)) as { error?: unknown } | null;
      return body?.error === 'use_dpop_nonce' ? send() : res;
    };
  }
}
