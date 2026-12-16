/**
 * /admin/federation: members of other deployments who used groups here through their own app
 * (docs/federation.md), most recent first, and the site admins' blocks: of one person, or of
 * everyone whose account server is one host. A block ends their sessions through other apps and
 * their live streams at once when the social space is running, and refuses their next sign-in
 * either way, here as well (`completeSignIn`). Each is audited.
 */

import { fail } from '@sveltejs/kit';
import { deploymentHost, isDid } from '@dogpark/shared';
import type { FederationHomeStore } from '@dogpark/api';
import { field } from '#lib/server/admin/form.ts';
import * as blocking from '#lib/server/admin/federation.ts';
import { dev } from '$app/env';
import { socialEnabled } from '#lib/server/config.ts';
import { sql } from '#lib/server/db/index.ts';
import { requireSiteAdmin } from '#lib/server/guards.ts';
import { createHomeStore } from '#lib/server/social/federation/home-store.ts';
import type { Actions, PageServerLoad } from './$types';

const RECENT = 100;

/** The running home, which also ends sessions, or the store alone when the social space is off or down. */
async function home() {
	if (!socialEnabled) return null;
	try {
		return (await (await import('#lib/server/social/runtime.ts')).socialRuntime()).home;
	} catch {
		return null;
	}
}

const store = (): FederationHomeStore => createHomeStore(sql);

/** The running home's blocks, or the store's alone. */
async function blocks(): Promise<blocking.Blocks> {
	const running = await home();
	if (running) {
		return {
			blockPerson: (did, by) => running.blockPerson(did, by),
			unblockPerson: (did) => running.unblockPerson(did),
			blockHost: async (host, by) => void (await running.blockHost(host, by)),
			unblockHost: (host) => running.unblockHost(host)
		};
	}
	const s = store();
	return {
		blockPerson: (did, by) => s.block(did, by, Date.now()),
		unblockPerson: (did) => s.unblock(did),
		blockHost: (host, by) => s.blockHost(host, by, Date.now()),
		unblockHost: (host) => s.unblockHost(host)
	};
}

export const load: PageServerLoad = async (event) => {
	requireSiteAdmin(event);
	const [people, hosts] = await Promise.all([store().recent(RECENT), store().blockedHosts()]);
	return { people, hosts };
};

const refused = (action: string, message: string) => fail(400, { action, ok: false, message });

export const actions: Actions = {
	block: async (event) => {
		const admin = requireSiteAdmin(event);
		const did = field(await event.request.formData(), 'did');
		if (!isDid(did)) return refused('people', 'That is not a DID.');
		await blocking.blockPerson(sql, await blocks(), { actorId: admin.id, did });
		return { action: 'people', ok: true, message: 'Blocked. They cannot sign in here, through any app, and their sessions through other apps have ended.' };
	},
	unblock: async (event) => {
		const admin = requireSiteAdmin(event);
		const did = field(await event.request.formData(), 'did');
		if (!isDid(did)) return refused('people', 'That is not a DID.');
		await blocking.unblockPerson(sql, await blocks(), { actorId: admin.id, did });
		return { action: 'people', ok: true, message: 'Unblocked. They can sign in here again.' };
	},
	blockHost: async (event) => {
		const admin = requireSiteAdmin(event);
		const typed = field(await event.request.formData(), 'host');
		const host = deploymentHost(typed, dev);
		if (!host) return fail(400, { action: 'hosts', ok: false, message: 'Type a host, such as pds.example.org.', values: { host: typed } });
		await blocking.blockHost(sql, await blocks(), { actorId: admin.id, host });
		return { action: 'hosts', ok: true, message: `Blocked everyone whose account is on ${host}.` };
	},
	unblockHost: async (event) => {
		const admin = requireSiteAdmin(event);
		const host = field(await event.request.formData(), 'host');
		await blocking.unblockHost(sql, await blocks(), { actorId: admin.id, host });
		return { action: 'hosts', ok: true, message: `Unblocked ${host}.` };
	}
};
