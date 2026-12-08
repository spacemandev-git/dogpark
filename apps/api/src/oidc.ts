/**
 * The OIDC issuer SpacetimeDB trusts. SpacetimeDB fetches our discovery document and JWKS to check
 * the tokens clients (and the API itself) connect with, so these two documents must be served even
 * while the index is down. Tokens are ES256 JWTs with `aud` = `dogpark-stdb`.
 */

import { STDB_AUDIENCE, STDB_SERVICE_SUBJECT, stdbSubject } from '@dogpark/shared';
import { Hono } from 'hono';
import { calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, SignJWT, type JWK } from 'jose';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ServiceIndex } from '@dogpark/stdb';
import type { Config } from './config.ts';
import type { AppEnv, AuthMiddleware, Logger } from './context.ts';

export const STDB_TOKEN_TTL_MS = 60 * 60 * 1000;

export interface OidcIssuer {
  issuer: string;
  discovery(): Record<string, unknown>;
  jwks(): { keys: JWK[] };
  /** A token for SpacetimeDB naming `sub`, valid for an hour. */
  mint(sub: string, now: number): Promise<{ token: string; expiresAt: number }>;
  /** The API's own token (`sub` = `service:dogpark-api`), which owns the database. */
  mintServiceToken(): Promise<string>;
}

export interface OidcOptions {
  /** Where a development key is kept when `OIDC_PRIVATE_JWK` is empty. */
  devKeyFile?: string;
  log: Logger;
}

async function loadPrivateJwk(config: Config, options: OidcOptions): Promise<JWK> {
  if (config.stdb.oidcPrivateJwk) {
    try {
      return JSON.parse(config.stdb.oidcPrivateJwk) as JWK;
    } catch {
      throw new Error('OIDC_PRIVATE_JWK is not valid JSON.');
    }
  }
  if (config.env === 'production') throw new Error('OIDC_PRIVATE_JWK is required in production.');
  // Development: keep one key across restarts, since the service identity that owns the local
  // database is derived from issuer + subject and SpacetimeDB checks our signature on every connect.
  const file = options.devKeyFile ?? '.data/oidc-dev-key.json';
  const existing = Bun.file(file);
  if (await existing.exists()) return (await existing.json()) as JWK;
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  await mkdir(dirname(file), { recursive: true });
  await Bun.write(file, JSON.stringify(jwk));
  options.log.info('generated a development OIDC signing key', { file });
  return jwk;
}

export async function createOidcIssuer(config: Config, options: OidcOptions, jwk?: JWK): Promise<OidcIssuer> {
  const privateJwk = jwk ?? (await loadPrivateJwk(config, options));
  if (privateJwk.kty !== 'EC' || privateJwk.crv !== 'P-256' || !privateJwk.d) {
    throw new Error('The OIDC signing key must be a P-256 private JWK (ES256).');
  }
  const kid = privateJwk.kid ?? (await calculateJwkThumbprint(privateJwk));
  const key = await importJWK(privateJwk, 'ES256');
  const { d: _private, ...publicPart } = privateJwk;
  const publicJwk: JWK = { ...publicPart, kid, alg: 'ES256', use: 'sig' };
  const issuer = config.stdb.issuer;

  const mint = async (sub: string, now: number) => {
    const expiresAt = now + STDB_TOKEN_TTL_MS;
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid, typ: 'JWT' })
      .setIssuer(issuer)
      .setSubject(sub)
      .setAudience(STDB_AUDIENCE)
      .setIssuedAt(Math.floor(now / 1000))
      .setExpirationTime(Math.floor(expiresAt / 1000))
      .sign(key);
    return { token, expiresAt };
  };

  return {
    issuer,
    discovery: () => ({
      issuer,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      response_types_supported: ['id_token'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['ES256'],
    }),
    jwks: () => ({ keys: [publicJwk] }),
    mint,
    mintServiceToken: async () => (await mint(STDB_SERVICE_SUBJECT, Date.now())).token,
  };
}

/** The issuer's service token. Exported by name for the index connection. */
export function mintServiceToken(issuer: OidcIssuer): Promise<string> {
  return issuer.mintServiceToken();
}

/** The two discovery documents. Needs no index, so it is mounted before anything else. */
export function oidcDocumentRoutes(issuer: OidcIssuer): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.get('/.well-known/openid-configuration', (c) => {
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(issuer.discovery());
  });
  app.get('/.well-known/jwks.json', (c) => {
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(issuer.jwks());
  });
  return app;
}

export function stdbTokenRoutes(issuer: OidcIssuer, auth: AuthMiddleware, index: Pick<ServiceIndex, 'signedOutAt'>, now: () => number): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.get('/api/stdb/token', auth.requireViewer, async (c) => {
    c.header('Cache-Control', 'no-store');
    const { did } = c.var.viewer;
    // The subject names the person's last "sign out everywhere"; the module accepts no other.
    return c.json(await issuer.mint(stdbSubject(did, index.signedOutAt(did)), now()));
  });
  return app;
}
