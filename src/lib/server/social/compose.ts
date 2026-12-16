/**
 * Puts the social space together: the Postgres index, the realtime hub, the gateway, media, the
 * background work and the API's routes, in the order `@dogpark/api` asks for.
 *
 * This file imports nothing of SvelteKit, so the app (`runtime.ts`, which reads the environment
 * and hands it in) and a test (`compose.test.ts`, with its own database) build the same thing.
 * Nothing here starts a timer until `start()`.
 */

import type postgres from 'postgres';
import {
	blockedAuthors,
	createApp,
	createFederationApp,
	createFederationHome,
	createLiveGateway,
	createMediaService,
	createMemoryGateway,
	createPushService,
	createReconciler,
	createReminders,
	createSecrets,
	embedRoutes,
	mediaRoutes,
	pushRoutes,
	syncRoutes,
	type AppOptions,
	type Config,
	type Deps,
	type FederationHome,
	type FederationHomeOptions,
	type Gateway,
	type Logger,
	type PartFactory,
	type PeopleDirectory,
	type PersonSessions,
	type RequestCommunity,
	type RequestIdentity
} from '@dogpark/api';
import type { Communities } from '@dogpark/communities';
import type { ChangeSink } from './db/index.ts';
import { createPgFederationStore } from './federation/app-store.ts';
import { createHub, type RunningHub } from './hub/index.ts';
import { createPgServiceIndex, type PgServiceIndex } from './index/index.ts';
import { UNUSED_FILES_SWEEP_MS, removeUnusedFiles } from './unused-files.ts';

export interface ComposeOptions {
	config: Config;
	/** The root Postgres client (not a transaction). It is the caller's to end. */
	db: postgres.Sql;
	/** Members' OAuth sessions, for the live gateway. Unused with `config.devAuth`. */
	sessions: PersonSessions;
	/** Who people search may show: the site's rule about its members. */
	directory: PeopleDirectory;
	/**
	 * Communities, their groups and limits. When it can say that a community's groups changed
	 * outside the social API (a group moved to another community), `onChange` lets the live views
	 * follow; changes made through the social API are seen here either way.
	 */
	communities: Deps['communities'] & Pick<Communities, 'limits'> & { onChange?(listener: (change: { communityId: string; did?: string }) => void): () => void };
	now: () => number;
	log: Logger;
	/** Counts media bytes sent, for the owner's dashboard (`platform/traffic.ts`). */
	traffic?: Deps['traffic'];
	/** Passed to `createApp` (tests loosen the rate limits). */
	app?: Pick<AppOptions, 'rateLimits' | 'mapTiles'>;
	/**
	 * What this deployment does for members of other deployments who use its groups
	 * (docs/federation.md). Absent: it serves none (`ComposedSocial.home` is null).
	 */
	home?: Omit<FederationHomeOptions, 'buildApp' | 'closeStreams' | 'blocksChanged'>;
}

export interface ComposedSocial {
	index: PgServiceIndex;
	hub: RunningHub;
	gateway: Gateway;
	/** The home's side of groups across deployments: `/federation/`, and blocks. Null without `options.home`. */
	home: FederationHome | null;
	/**
	 * One request, as the signed-in member `identity` (or nobody), to the app of `community` (null:
	 * the platform's own site), from `address` (or an unknown one).
	 */
	fetch(request: Request, identity: RequestIdentity | null, community: RequestCommunity | null, address?: string | null): Promise<Response>;
	/**
	 * What the social space lets go of when a member signs out (the site's sign-out hook,
	 * `identity/signed-out.ts`, calls it through `runtime.ts`): their open streams, of that browser
	 * or of all of them, and, when every session ended (sign out everywhere, a ban, the last
	 * browser signing out), every push device they registered, so no phone or browser of theirs is
	 * pushed anything again. A single browser's own device is unregistered by that browser before
	 * it signs out (`src/lib/components/site/sign-out.ts`, the social client's `signOut`).
	 */
	signedOut(event: { did: string; sessionId: string | null }): Promise<void>;
	/** An account was suspended or restored: what they wrote in any group is hidden or shown again now. */
	shutOutChanged(): void;
	/** Every route and middleware of the app, as Hono lists them: a test checks each is named for own domains. */
	routes: readonly { method: string; path: string }[];
	/** Starts push, event reminders and, with a live gateway, the reconciler. */
	start(): void;
	/** Stops the background work and the hub's streams, then closes the index. */
	stop(): Promise<void>;
}

export async function composeSocial(options: ComposeOptions): Promise<ComposedSocial> {
	const { config, db, now, log, directory } = options;
	const source = options.communities;
	const secrets = createSecrets(config.appSecret, now);

	// The index publishes what it commits to the hub, and the hub hands its own commits back to the
	// index: a sink that forwards to the hub once it exists breaks the circle. Nothing is written
	// between the two lines that follow, so nothing is published into the gap.
	let hub: RunningHub | undefined;
	const changes: ChangeSink = { publish: (batch) => hub?.changes.publish(batch) };
	const index = await createPgServiceIndex({ db, changes, now, log });
	// The live views list, per stream, the groups its community shows to its person; asked at each run.
	// `ownOnly`: a stream on the community's own domain, which sees its own groups and none added from elsewhere.
	const lensOf = (community: string | null, did: string, ownOnly = false): readonly string[] =>
		community ? [...source.groupsOf(community), ...(ownOnly ? [] : source.addedGroups(community, did))] : [];
	hub = createHub({ db, index, now, log, lensOf });
	const running = hub;
	const lensMoved = (communityId: string, did?: string) =>
		running.changes.publish([did === undefined ? { table: 'community', communityId } : { table: 'community', communityId, did }]);
	// Every change the social API makes to a community's groups moves the lens of the streams it touches.
	const communities: Deps['communities'] = {
		siteFor: (host) => source.siteFor(host),
		bySlug: (slug) => source.bySlug(slug),
		byId: (id) => source.byId(id),
		communityOf: (groupDid) => source.communityOf(groupDid),
		homeOf: (groupDid) => source.homeOf(groupDid),
		groupsOf: (id) => source.groupsOf(id),
		addedGroups: (id, did) => source.addedGroups(id, did),
		addedIn: (groupDid, did) => source.addedIn(groupDid, did),
		originOf: (id) => source.originOf(id),
		async addGroup(communityId, did, groupDid) {
			await source.addGroup(communityId, did, groupDid);
			lensMoved(communityId, did);
		},
		async removeAddedGroup(communityId, did, groupDid) {
			await source.removeAddedGroup(communityId, did, groupDid);
			lensMoved(communityId, did);
		},
		async claimGroup(communityId, groupDid) {
			await source.claimGroup(communityId, groupDid);
			lensMoved(communityId);
		},
		async forgetGroup(groupDid) {
			const owner = source.communityOf(groupDid)?.id;
			await source.forgetGroup(groupDid);
			if (owner) lensMoved(owner);
		}
	};
	const offChange = source.onChange?.((change) => {
		lensMoved(change.communityId, change.did);
		// The community itself changed (suspended or restored, say): its groups close or open in
		// every app (`openGroupSql`), so every view reading them runs again, whoever's stream it is.
		if (change.did === undefined) {
			running.changes.publish(
				source.groupsOf(change.communityId).flatMap((groupDid) => [
					{ table: 'group' as const, groupDid },
					{ table: 'membership' as const, groupDid }
				])
			);
		}
	});

	try {
		// The gateway: in memory with DEV_AUTH, otherwise live, acting for members through the OAuth
		// sessions the site keeps (it signs the service account in, and throws if it cannot).
		const gatewayDeps = { config, index, secrets, log, now };
		const gateway = config.devAuth
			? createMemoryGateway(gatewayDeps)
			: await createLiveGateway(gatewayDeps, { sessions: options.sessions });

		const base = { config, index, gateway, secrets, log, now, directory, communities, limits: source.limits, traffic: options.traffic };
		const media = createMediaService(base);
		const deps: Deps = { ...base, media };
		// What members here do at other deployments (`/remote`, `/api/federation`).
		const federation = createFederationApp(deps, { store: createPgFederationStore(db) });

		// Background work, and the sync routes the group host calls.
		// The home's blocks keep people out of what the reconciler indexes too, not only out of sessions.
		const reconciler = createReconciler(deps, options.home ? { shutOut: blockedAuthors(options.home.store, options.home.resolveDid) } : {});
		const push = createPushService(deps);
		const reminders = createReminders(deps);
		const sync = syncRoutes(deps, reconciler);

		// The app. The site's own `/oauth` documents stay the site's.
		const parts: PartFactory[] = [
			(auth) => mediaRoutes(deps, auth),
			(auth) => pushRoutes(deps, auth),
			(auth) => embedRoutes(deps, auth),
			(auth) => running.routes(auth),
			(auth) => federation.routes(auth),
			() => sync
		];
		// Members of other deployments are served by an app of their own, whose gateway hands their
		// writes back to their app; no ordinary request ever reaches it.
		const home = options.home
			? createFederationHome(deps, {
					...options.home,
					closeStreams: (did, sessionId, lapsed) => running.closeFor(did, sessionId, lapsed),
					blocksChanged: () => reconciler.shutOutChanged(),
					buildApp: (handing) => {
						const theirs: Deps = { ...deps, gateway: handing };
						return createApp(theirs, {
							...options.app,
							parts: [(auth) => mediaRoutes(theirs, auth), (auth) => embedRoutes(theirs, auth), (auth) => running.routes(auth)]
						}).app;
					}
				})
			: null;
		if (home) parts.push(() => home.routes());
		const { app } = createApp(deps, { ...options.app, parts });

		let started = false;
		let stopped = false;
		let unusedFiles: ReturnType<typeof setInterval> | undefined;
		return {
			index,
			hub: running,
			gateway,
			home,
			fetch: (request, identity, community, address) => Promise.resolve(app.fetch(request, { identity, community, address: address ?? null })),
			async signedOut({ did, sessionId }) {
				running.closeFor(did, sessionId);
				federation.signedOut({ did, sessionId });
				// Every session ended (a ban among them): their sessions as a visitor here end too.
				if (sessionId === null) home?.endSessionsOf(did);
				if (sessionId === null) await push.forgetDevicesOf(did);
			},
			// With the memory gateway the reconciler never started, and this starts nothing.
			shutOutChanged: () => reconciler.shutOutChanged(),
			routes: app.routes.map((r) => ({ method: r.method, path: r.path })),
			start() {
				if (started || stopped) return;
				started = true;
				push.start();
				reminders.start();
				unusedFiles = setInterval(() => {
					removeUnusedFiles(db, media, now()).catch((error: unknown) => log.warn('social: removing unused files failed', { error }));
				}, UNUSED_FILES_SWEEP_MS);
				unusedFiles.unref();
				// The memory gateway forgets its records on restart, and a sweep would then delete them
				// from the index; the routes' own notifications still reach the reconciler.
				if (!config.devAuth) reconciler.start();
			},
			// Requests in flight are the adapter's to drain (it emits `sveltekit:shutdown` after).
			async stop() {
				if (stopped) return;
				stopped = true;
				reconciler.stop();
				push.stop();
				reminders.stop();
				clearInterval(unusedFiles);
				offChange?.();
				running.stop();
				await index.close().catch((error: unknown) => log.warn('social: index close failed', { error }));
			}
		};
	} catch (error) {
		running.stop();
		await index.close().catch(() => undefined);
		throw error;
	}
}
