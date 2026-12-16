/**
 * The social space in this process: reads the site's environment, has `compose.ts` build the
 * index, the realtime hub and the API from it, starts the background work (push, event reminders,
 * the reconciler) and stops it. One per process, built on first use (`hooks.server.ts`'s `init`
 * asks for it at server start).
 *
 * Only `mount.ts`, `hooks.server.ts` and `/healthz` load this module, and only with
 * `socialEnabled`, through a dynamic import: with the social space off, nothing of it is loaded.
 *
 * A failed start (a missing variable, Postgres unreachable, the group host refusing the service
 * account) fails the social space alone: `socialRuntime()` rejects, the routes answer 503, the
 * log says why, and the next request after `RETRY_AFTER_MS` tries again. The rest of the site
 * never waits for it.
 */

import { createHash } from 'node:crypto';
import { building, dev } from '$app/env';
import {
	APP_SECRET,
	AWS_ACCESS_KEY_ID,
	AWS_ENDPOINT_URL_S3,
	AWS_REGION,
	AWS_SECRET_ACCESS_KEY,
	BUCKET_NAME,
	FEDERATION,
	FEDERATION_PEERS,
	FFMPEG_PATH,
	FFPROBE_PATH,
	GROUP_HANDLE_DOMAIN,
	GROUP_HOST_DID,
	GROUP_HOST_URL,
	HEIF_DEC_PATH,
	MAP_ATTRIBUTION,
	MAP_TILE_URL,
	MEDIA_DRIVER,
	MEDIA_FS_DIR,
	OAUTH_PRIVATE_JWK,
	PDS_URL,
	PLC_URL,
	SERVICE_ACCOUNT_HANDLE,
	SERVICE_ACCOUNT_PASSWORD,
	SITE_DID_PRIVATE_JWK,
	SYNC_NOTIFY_URL,
	VAPID_PRIVATE_KEY,
	VAPID_PUBLIC_KEY,
	VAPID_SUBJECT
} from '$app/env/private';
import { createDidDocuments, createHomeGroupHost, createLogger, loadConfig, siteDidFor, type Config, type FederationHome } from '@dogpark/api';
import type { ProvisioningHost } from '@dogpark/communities';
import type { ServiceIndex } from '@dogpark/index';
import { devAuthEnabled, platformUrl, publicUrl, selfHosted } from '#lib/server/config.ts';
import { publicAvatar } from '#lib/server/account/avatar.ts';
import { isUuid } from '#lib/server/core/accounts.ts';
import { operator } from '#lib/server/operator.ts';
import { iconTagOf, iconUrl } from '#lib/social/site.ts';
import { createHomeStore } from './federation/home-store.ts';
import { sql } from '#lib/server/db/index.ts';
import { communitiesReady } from '#lib/server/site.ts';
import { createTrafficCounter } from '#lib/server/platform/traffic.ts';
import { composeSocial, type ComposedSocial } from './compose.ts';
import { createPeopleDirectory, createPersonSessions, onSignedOut, onSuspensionChanged } from './identity/index.ts';

export interface SocialRuntime {
	/** See `ComposedSocial.fetch`. */
	fetch: ComposedSocial['fetch'];
	index: ServiceIndex;
	/** Communities' home groups on the group host, for the platform's provisioner (`platform/`). */
	homeGroups: ProvisioningHost;
	/** What this deployment does for members of other deployments: `/federation/`, and the site admins' blocks. */
	home: FederationHome | null;
	/** A person deleted their account here: see `ServiceIndexWrites.deleteUser` for what goes and what stays. */
	forgetPerson(did: string): Promise<void>;
	stop(): Promise<void>;
}

export type SocialStatus = 'idle' | 'starting' | 'ready' | 'failed';

/** How long a failed start is remembered before the next request tries again. */
const RETRY_AFTER_MS = 30_000;

/**
 * The environment `loadConfig` reads, from the site's validated variables. `APP_SECRET` is the
 * site's, in whatever form the site accepts it (any 32+ characters); the API wants base64url, so
 * it gets a SHA-256 of it under its own label, which also keeps its keys apart from the site's.
 */
function socialEnv(): Record<string, string> {
	return {
		NODE_ENV: dev ? 'development' : 'production',
		DEV_AUTH: devAuthEnabled ? '1' : '',
		PUBLIC_URL: publicUrl,
		APP_SECRET: createHash('sha256').update(`dogpark-social:${APP_SECRET}`).digest('base64url'),
		PDS_URL,
		PLC_URL,
		OAUTH_PRIVATE_JWK,
		GROUP_HOST_URL,
		GROUP_HOST_DID,
		GROUP_HANDLE_DOMAIN,
		SERVICE_ACCOUNT_HANDLE,
		SERVICE_ACCOUNT_PASSWORD,
		SITE_DID_PRIVATE_JWK,
		SYNC_NOTIFY_URL,
		MEDIA_DRIVER,
		MEDIA_FS_DIR,
		BUCKET_NAME,
		AWS_ENDPOINT_URL_S3,
		AWS_REGION,
		AWS_ACCESS_KEY_ID,
		AWS_SECRET_ACCESS_KEY,
		FFMPEG_PATH,
		FFPROBE_PATH,
		HEIF_DEC_PATH,
		VAPID_PUBLIC_KEY,
		VAPID_PRIVATE_KEY,
		VAPID_SUBJECT,
		MAP_TILE_URL,
		MAP_ATTRIBUTION,
		FEDERATION,
		FEDERATION_PEERS
	};
}

/**
 * `/federation/avatars/<id>`: a picture of an account here, as `/avatars/<id>` serves it to anyone.
 * Through the member's app, so their browser asks nobody else.
 */
async function federatedAvatar(id: string): Promise<Response> {
	const avatar = isUuid(id) ? await publicAvatar(sql, id) : null;
	if (!avatar) return Response.json({ error: 'NotFound', message: 'That picture could not be found.' }, { status: 404 });
	return new Response(avatar.bytes as Uint8Array<ArrayBuffer>, {
		headers: {
			'Content-Type': avatar.contentType,
			'Content-Length': String(avatar.bytes.byteLength),
			'Content-Security-Policy': "default-src 'none'; sandbox",
			'Cache-Control': 'public, max-age=300'
		}
	});
}

async function build(): Promise<SocialRuntime> {
	const config: Config = loadConfig(socialEnv());
	const log = createLogger();
	const communityService = await communitiesReady();
	const traffic = createTrafficCounter({ db: sql, communityOf: (groupDid) => communityService.communityOf(groupDid)?.id ?? null });
	const social = await composeSocial({
		config,
		db: sql,
		sessions: createPersonSessions(sql),
		directory: createPeopleDirectory(sql),
		communities: communityService,
		traffic,
		now: () => Date.now(),
		log,
		home: {
			store: createHomeStore(sql),
			resolveDid: createDidDocuments(config),
			name: selfHosted ? platformUrl.host : 'Dog Park',
			terms: operator ? { version: operator.terms, url: `${publicUrl}/terms`, privacyUrl: `${publicUrl}/privacy` } : null,
			communities: {
				all: () => communityService.all(),
				iconUrl: (community) =>
					`${communityService.originOf(community.id)}${iconUrl(iconTagOf(community.brand.iconVersion, community.brand.accent, community.name), 512)}`
			},
			avatar: federatedAvatar
		}
	});

	// A sign-out (one browser, every browser, a ban) ends that person's open streams at once,
	// instead of at their next reconnect; when every session ended (`sessionId` null) it also
	// forgets every push device they registered (`ComposedSocial.signedOut`).
	const stopListening = onSignedOut((event) => social.signedOut(event));
	const stopHearingSuspensions = onSuspensionChanged(() => social.shutOutChanged());

	social.start();
	traffic.start();
	log.info('social: ready', { gateway: config.devAuth ? 'memory' : 'live', media: config.media.driver });

	const homeGroups = createHomeGroupHost({
		gateway: social.gateway,
		index: social.index,
		now: () => Date.now(),
		log,
		service: siteDidFor(config.publicUrl),
		handleOf: async (did) => {
			const [row] = await sql<{ handle: string | null }[]>`SELECT handle FROM accounts WHERE did = ${did}`;
			return row?.handle ?? null;
		}
	});

	let stopped = false;
	return {
		index: social.index,
		home: social.home,
		homeGroups,
		forgetPerson: (did) => social.index.deleteUser(did),
		fetch: social.fetch,
		async stop() {
			if (stopped) return;
			stopped = true;
			stopListening();
			stopHearingSuspensions();
			await social.stop();
			await traffic.stop();
			log.info('social: stopped');
		}
	};
}

/**
 * The one runtime of this process, kept on `globalThis` so a dev server's hot reload, which
 * evaluates this module again, finds the runtime the previous copy built instead of making a
 * second set of timers.
 */
interface Slot {
	runtime: Promise<SocialRuntime> | null;
	status: SocialStatus;
	failedAt: number;
}

const SLOT_KEY = Symbol.for('dogpark.social.runtime');
const slot: Slot = ((globalThis as Record<symbol, unknown>)[SLOT_KEY] as Slot | undefined) ?? {
	runtime: null,
	status: 'idle',
	failedAt: 0
};
(globalThis as Record<symbol, unknown>)[SLOT_KEY] = slot;

// A hot reload that evaluates this module again means the code behind the runtime changed: stop
// the one the previous copy built, so the next request builds one from the new code. (In
// production this module is evaluated once and there is nothing to stop.)
if (slot.runtime) {
	const previous = slot.runtime;
	slot.runtime = null;
	slot.status = 'idle';
	void previous.then((runtime) => runtime.stop()).catch(() => undefined);
}

/** The runtime, built on first use. Rejects while the last start failed less than a moment ago. */
export function socialRuntime(): Promise<SocialRuntime> {
	if (building) return Promise.reject(new Error('The social space does not run during a build.'));
	if (slot.status === 'failed' && Date.now() - slot.failedAt >= RETRY_AFTER_MS) slot.runtime = null;
	if (!slot.runtime) {
		slot.status = 'starting';
		const started = build();
		slot.runtime = started;
		started.then(
			() => {
				if (slot.runtime === started) slot.status = 'ready';
			},
			(error: unknown) => {
				if (slot.runtime !== started) return;
				slot.status = 'failed';
				slot.failedAt = Date.now();
				createLogger().error('social: could not start; its routes answer 503 until it can', {
					error,
					retryInMs: RETRY_AFTER_MS
				});
			}
		);
	}
	return slot.runtime;
}

/** For `/healthz`: where the runtime is, without starting it. */
export function socialStatus(): SocialStatus {
	return slot.status;
}

/** Stops the runtime's background work and closes its index. `hooks.server.ts` calls it at shutdown. */
export async function stopSocialRuntime(): Promise<void> {
	const current = slot.runtime;
	slot.runtime = null;
	slot.status = 'idle';
	if (current) await current.then((runtime) => runtime.stop()).catch(() => undefined);
}
