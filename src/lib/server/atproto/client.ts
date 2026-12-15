/**
 * Builds the atproto OAuth client from plain settings, so the app (`index.ts`), the tests and the
 * scripts make it the same way. `@atproto/oauth-client-node` does not load under Bun, so this is
 * the browser-neutral `@atproto/oauth-client` with Node's crypto and `@atproto/jwk-jose` keys.
 *
 * Two clients can be built over the same stores: sign-in's, whose `fetch` allows `safe-fetch`'s
 * default 10 s / 1 MB per call, and the social space's (`fetchBudget: SOCIAL_FETCH_BUDGET`), which
 * acts for people at their PDS through the same stored sessions with the time and size a group
 * read or a blob upload needs. Both go through the same SSRF guard, and both take the same
 * per-account lock around a token refresh, so neither can refresh behind the other's back.
 */

import { createHash, randomBytes } from 'node:crypto';
import { JoseKey } from '@atproto/jwk-jose';
import { OAuthClient, type SessionStore } from '@atproto/oauth-client';
import type postgres from 'postgres';
import { parseClientKeys } from './keys.ts';
import { clientMetadataFor, clientModeFor, type ClientMode } from './metadata.ts';
import { createSafeFetch } from './safe-fetch.ts';
import { createSealer } from './seal.ts';
import { createPgLock, createSessionStore, createStateStore } from './stores.ts';

export interface OAuthSettings {
	publicUrl: string;
	appSecret: string;
	/** Required for the confidential client (any https PUBLIC_URL). */
	privateJwk: string;
	pdsUrl: string;
	plcUrl: string;
	/** True on a production build: never talk http to an authorization server or PDS. */
	production: boolean;
	/** `socialEnabled`: the metadata declares the social scopes as well (`metadata.ts`). */
	social?: boolean;
	/** Per-call limits for hosts outside our configuration; `safe-fetch`'s defaults when absent. */
	fetchBudget?: { timeoutMs: number; maxBytes: number };
	/**
	 * For a client whose sessions must not be sign-in's (the handle change, `handles/authorize.ts`):
	 * where its sessions live instead, and a prefix on its pending states' keys, so sign-in's client
	 * cannot find them.
	 */
	separate?: { sessionStore: SessionStore; statePrefix: string };
}

/** What the social space's client allows a person's PDS per call: what Dog Park's XRPC allowed. */
export const SOCIAL_FETCH_BUDGET = { timeoutMs: 30_000, maxBytes: 8 * 1024 * 1024 };

export interface AppOAuth {
	client: OAuthClient;
	mode: ClientMode;
	stateStore: ReturnType<typeof createStateStore>;
	/** The stored OAuth sessions, read without refreshing (`identity/access.ts` reads granted scopes). */
	sessionStore: SessionStore;
	pdsUrl: string;
	/** Whether `.test` handles may be typed in (the local network hands them out). */
	allowTestHandles: boolean;
}

export async function createAppOAuth(sql: postgres.Sql, settings: OAuthSettings): Promise<AppOAuth> {
	const mode = clientModeFor(settings.publicUrl);
	if (mode === 'loopback' && settings.production) {
		throw new Error('A production build needs an https PUBLIC_URL.');
	}
	const keys = mode === 'confidential' ? await requireKeys(settings.privateJwk) : null;
	const sealer = createSealer(settings.appSecret);
	const stateStore = createStateStore(sql, sealer, settings.separate?.statePrefix);

	// http to a PDS or authorization server only for a local development network.
	const allowHttp = !settings.production && settings.plcUrl.startsWith('http:');
	const fetch = createSafeFetch({
		trustedHosts: [settings.pdsUrl, settings.plcUrl].map((url) => new URL(url).host),
		...(settings.fetchBudget ?? {})
	});
	const sessionStore = settings.separate?.sessionStore ?? createSessionStore(sql, sealer);

	const client = new OAuthClient({
		responseMode: 'query',
		clientMetadata: clientMetadataFor(settings.publicUrl, { social: settings.social ?? false }),
		keyset: keys ?? undefined,
		allowHttp,
		fetch,
		// Our own PDS resolves handles (DNS TXT and /.well-known) for us, so the app does no DNS of
		// its own for handles. The library then checks the DID document names the handle back.
		handleResolver: settings.pdsUrl,
		plcDirectoryUrl: settings.plcUrl,
		stateStore,
		sessionStore,
		runtimeImplementation: {
			createKey: (algs) => JoseKey.generate(algs),
			getRandomValues: (length) => new Uint8Array(randomBytes(length)),
			digest: (bytes, alg) => new Uint8Array(createHash(alg.name).update(bytes).digest()),
			requestLock: createPgLock(sql)
		}
	});

	return { client, mode, stateStore, sessionStore, pdsUrl: settings.pdsUrl, allowTestHandles: allowHttp };
}

async function requireKeys(raw: string) {
	if (!raw.trim()) {
		throw new Error('OAUTH_PRIVATE_JWK is required when PUBLIC_URL is https. `bun run secrets:generate` makes one.');
	}
	return (await parseClientKeys(raw)).keys;
}
