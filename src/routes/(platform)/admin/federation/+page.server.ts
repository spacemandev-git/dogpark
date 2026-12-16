/**
 * /admin/federation: members of other deployments who used groups here through their own app
 * (docs/federation.md), most recent first, and the site admins' blocks: of one person, or of
 * everyone whose account server is one host. A block ends their sessions and live streams at once
 * when the social space is running, and refuses their next sign-in either way.
 */

import { fail } from '@sveltejs/kit';
import { deploymentHost, isDid } from '@dogpark/shared';
import type { FederationHomeStore } from '@dogpark/api';
import { field } from '#lib/server/admin/form.ts';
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
		const running = await home();
		if (running) await running.blockPerson(did, admin.id);
		else await store().block(did, admin.id, Date.now());
		return { action: 'people', ok: true, message: running ? 'Blocked. Their sessions here have ended.' : 'Blocked. They cannot sign in here.' };
	},
	unblock: async (event) => {
		requireSiteAdmin(event);
		const did = field(await event.request.formData(), 'did');
		if (!isDid(did)) return refused('people', 'That is not a DID.');
		const running = await home();
		if (running) await running.unblockPerson(did);
		else await store().unblock(did);
		return { action: 'people', ok: true, message: 'Unblocked. They can sign in here again.' };
	},
	blockHost: async (event) => {
		const admin = requireSiteAdmin(event);
		const typed = field(await event.request.formData(), 'host');
		const host = deploymentHost(typed, dev);
		if (!host) return fail(400, { action: 'hosts', ok: false, message: 'Type a host, such as pds.example.org.', values: { host: typed } });
		const running = await home();
		if (running) await running.blockHost(host, admin.id);
		else await store().blockHost(host, admin.id, Date.now());
		return { action: 'hosts', ok: true, message: `Blocked everyone whose account is on ${host}.` };
	},
	unblockHost: async (event) => {
		requireSiteAdmin(event);
		const host = field(await event.request.formData(), 'host');
		const running = await home();
		if (running) await running.unblockHost(host);
		else await store().unblockHost(host);
		return { action: 'hosts', ok: true, message: `Unblocked ${host}.` };
	}
};
