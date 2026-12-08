/**
 * Dog Park as a confidential atproto OAuth client: its client metadata and JWKS, the scope it asks
 * for, and the stores that keep each person's OAuth state and session as sealed `kv_secret` rows,
 * so a restart or another machine of the API picks them up.
 *
 * `@atproto/oauth-client-node` cannot load under Bun (its fetch layer needs an undici the Bun
 * runtime does not provide), so this builds the same client from `@atproto/oauth-client` with
 * Node's crypto and `@atproto/jwk-jose`.
 */

import { createHash, randomBytes } from 'node:crypto';
import { JoseKey } from '@atproto/jwk-jose';
import {
  Keyset,
  OAuthClient,
  type InternalStateData,
  type OAuthClientMetadataInput,
  type RuntimeLock,
  type SessionStore,
  type StateStore,
} from '@atproto/oauth-client';
import { NSID } from '@dogpark/shared';
import type { Config } from '../../config.ts';
import type { GatewayDeps } from '../../context.ts';

/** Where the person's PDS sends them back. `apps/api/src/auth/routes.ts` serves it. */
export const CALLBACK_PATH = '/auth/callback';
export const CLIENT_METADATA_PATH = '/oauth/client-metadata.json';
export const JWKS_PATH = '/oauth/jwks.json';

/** Group-host methods an admin's actions call through their PDS, beyond what `authParticipate` holds. */
const ADMIN_RPC = [
  'org.atgrp.internal.createGroup',
  'org.atgrp.internal.deleteGroup',
  'org.atgrp.internal.getGroup',
  'org.atgrp.internal.getGroupAuth',
  'org.atgrp.internal.listInvites',
  'org.atgrp.listJoinRequests',
  'org.atgrp.denyJoinRequest',
  'org.atgrp.mod.querySubjects',
  'org.atgrp.mod.updateSubject',
] as const;

/**
 * What Dog Park asks each person for. `space.dogpark.authFull` covers their posts, comments,
 * messages and profile; `org.atgrp.authParticipate` (the group host's set) their own place in
 * groups: asking to join, leaving, confirming, their inbox, reports. A permission set may only
 * name methods under its own NSID prefix, so the admin methods of `org.atgrp` are listed here
 * one by one rather than in `authFull`.
 */
export const OAUTH_SCOPE = [
  'atproto',
  `include:${NSID.authFull}`,
  'include:org.atgrp.authParticipate',
  ...ADMIN_RPC.map((lxm) => `rpc:${lxm}?aud=*`),
].join(' ');

const STATE_TTL_MS = 60 * 60 * 1000;

/** One process holds each lock; a session refresh never runs twice at once here. */
function localLock(): RuntimeLock {
  const tails = new Map<string, Promise<unknown>>();
  return async (name, fn) => {
    const previous = tails.get(name) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const tail = run.catch(() => undefined);
    tails.set(name, tail);
    try {
      return await run;
    } finally {
      if (tails.get(name) === tail) tails.delete(name);
    }
  };
}

type Stored<T extends { dpopKey: unknown }> = Omit<T, 'dpopKey'> & { dpopJwk: unknown };

/** A store of values holding a DPoP key, as sealed JSON rows under `prefix`. */
function sealedStore<T extends { dpopKey: JoseKey | { privateJwk?: unknown } }>(
  deps: GatewayDeps,
  prefix: string,
  ttlMs: number,
) {
  const purpose = `oauth:${prefix}`;
  return {
    async set(key: string, value: T) {
      const { dpopKey, ...rest } = value;
      const dpopJwk = dpopKey.privateJwk;
      if (!dpopJwk) throw new Error('The DPoP key has no private part to store.');
      const sealed = await deps.secrets.seal(purpose, JSON.stringify({ ...rest, dpopJwk }));
      await deps.index.putSecret({ key: `${prefix}:${key}`, value: sealed, expiresAt: ttlMs ? deps.now() + ttlMs : 0 });
    },
    async get(key: string): Promise<T | undefined> {
      const row = deps.index.getSecret(`${prefix}:${key}`);
      if (!row || (row.expiresAt && row.expiresAt < deps.now())) return undefined;
      const json = await deps.secrets.open(purpose, row.value);
      if (!json) return undefined;
      const { dpopJwk, ...rest } = JSON.parse(json) as Stored<T>;
      const dpopKey = await JoseKey.fromJWK(dpopJwk as Parameters<typeof JoseKey.fromJWK>[0]);
      return { ...rest, dpopKey } as unknown as T;
    },
    async del(key: string) {
      await deps.index.deleteSecret(`${prefix}:${key}`);
    },
  };
}

export interface DogParkOAuth {
  client: OAuthClient;
  metadata: OAuthClientMetadataInput;
}

/** The client metadata document, served at its own `client_id`. */
export function clientMetadataFor(config: Config): OAuthClientMetadataInput {
  const base = config.publicUrl;
  return {
    client_id: `${base}${CLIENT_METADATA_PATH}`,
    client_name: 'Dog Park',
    client_uri: base,
    redirect_uris: [`${base}${CALLBACK_PATH}`],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    scope: OAUTH_SCOPE,
    application_type: 'web',
    token_endpoint_auth_method: 'private_key_jwt',
    token_endpoint_auth_signing_alg: 'ES256',
    dpop_bound_access_tokens: true,
    jwks_uri: `${base}${JWKS_PATH}`,
  } as OAuthClientMetadataInput;
}

async function clientKey(config: Config) {
  // `use` is on its way out of JWKs the library accepts; the key's purpose is plain from `alg`.
  const { use: _use, ...jwk } = JSON.parse(config.atproto.oauthPrivateJwk) as Record<string, unknown>;
  return JoseKey.fromJWK(jwk as Parameters<typeof JoseKey.fromJWK>[0]);
}

/** The public half of the client's signing key, as the JWKS PDSes fetch from `jwks_uri`. */
export async function publicJwksFor(config: Config): Promise<{ keys: unknown[] }> {
  const key = await clientKey(config);
  return { keys: [key.publicJwk] };
}

/** `outward` is the `fetch` for every server a sign-in names: see `guardedFetch`. */
export async function createOAuth(deps: GatewayDeps, outward: typeof fetch): Promise<DogParkOAuth> {
  const { config } = deps;
  const keyset = new Keyset([await clientKey(config)]);
  const metadata = clientMetadataFor(config);
  // Development networks (PLC and PDS on http) need http; production never does.
  const allowHttp = config.env !== 'production' && config.atproto.plcUrl.startsWith('http:');

  const client = new OAuthClient({
    responseMode: 'query',
    clientMetadata: metadata,
    keyset,
    allowHttp,
    fetch: outward,
    // The PDS resolves any handle (DNS and well-known) for us, so the API needs no DNS code.
    handleResolver: config.atproto.pdsUrl,
    plcDirectoryUrl: config.atproto.plcUrl,
    stateStore: sealedStore<InternalStateData>(deps, 'oauth-state', STATE_TTL_MS) as unknown as StateStore,
    sessionStore: sealedStore<Parameters<SessionStore['set']>[1]>(deps, 'oauth-session', 0) as unknown as SessionStore,
    runtimeImplementation: {
      createKey: (algs) => JoseKey.generate(algs),
      getRandomValues: (length) => new Uint8Array(randomBytes(length)),
      digest: (bytes, alg) => new Uint8Array(createHash(alg.name).update(bytes).digest()),
      requestLock: localLock(),
    },
  });
  return { client, metadata };
}
