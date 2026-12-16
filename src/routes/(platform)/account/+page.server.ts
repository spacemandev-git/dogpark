/**
 * /account, on the platform: a person's name, bio and picture (the same in every community), their
 * handle (and taking one on a community's own domain, `#lib/server/handles`), the communities they
 * started, where they are signed in, signing out of one place or everywhere, and deleting what Dog
 * Park keeps about them.
 */

import { error, fail, redirect } from '@sveltejs/kit';
import { devAuthEnabled, signInPolicy } from '#lib/server/config.ts';
import { clearCookie } from '#lib/server/cookies.ts';
import { AvatarError, processAvatar, removeAvatar, storeAvatar } from '#lib/server/account/avatar.ts';
import { deleteAccountData, parseProfile, PROFILE_LIMITS, updateProfile } from '#lib/server/account/profile.ts';
import { getAccountById } from '#lib/server/core/accounts.ts';
import { deleteSessionById, listSessions } from '#lib/server/core/sessions.ts';
import { BlockedError, completeSignIn } from '#lib/server/core/signin.ts';
import { sql } from '#lib/server/db/index.ts';
import { requirePlatform, requireUser } from '#lib/server/guards.ts';
import { endOAuthSession } from '#lib/server/atproto/end.ts';
import { describeAccount, forgetSession, restoreSession, SignInError } from '#lib/server/atproto/flow.ts';
import { getOAuth } from '#lib/server/atproto/index.ts';
import { communities } from '#lib/server/site.ts';
import { signedOut } from '#lib/server/social/identity/signed-out.ts';
import { changeHandle, confirmManualChange, precheck, reserveForManualChange, type ChangeResult, type Target } from '#lib/server/handles/change.ts';
import { changeDeps, devPds, resolveCurrentHandle } from '#lib/server/handles/index.ts';
import { getHandleOAuth, NeedsPermission, startHandleAuthorization } from '#lib/server/handles/authorize.ts';
import { flash, handleView, takeFlash } from '#lib/server/handles/view.ts';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

function signedIn(event: Pick<RequestEvent, 'locals' | 'url'>) {
	requirePlatform(event);
	return requireUser(event);
}

/** A session's host, as people know it: "Dog Park" or the community's name. */
function placeName(host: string): string {
	const site = communities().siteFor(host);
	return site.kind === 'community' ? site.community.name : 'Dog Park';
}

export const load: PageServerLoad = async (event) => {
	const user = signedIn(event);
	const account = await getAccountById(sql, user.id);
	if (!account) redirect(303, '/');
	const sessions = await listSessions(sql, user.id);
	const service = communities();
	return {
		// `?deleted=` is set by deleting a community, for the message; it is only ever shown back as text.
		deleted: event.url.searchParams.get('deleted')?.slice(0, 60) ?? null,
		made: service.madeBy(user.did).map((c) => ({
			slug: c.slug,
			name: c.name,
			accent: c.brand.accent,
			iconVersion: c.brand.iconVersion,
			status: c.status,
			host: c.primaryHost
		})),
		account: {
			id: account.id,
			did: account.did,
			handle: account.handle,
			email: account.email,
			emailVerified: account.emailVerified,
			name: account.name,
			bio: account.bio ?? '',
			avatarVersion: account.avatarVersion
		},
		limits: PROFILE_LIMITS,
		handle: await handleView(account),
		handleResult: takeFlash(user.sessionId),
		sessions: sessions.map((s) => ({
			id: s.id,
			place: placeName(s.host),
			host: s.host,
			device: s.userAgent,
			lastSeenAt: s.lastSeenAt,
			current: s.id === user.sessionId
		}))
	};
};

/** A community and name from the form, or a handle from the person's own server. */
function targetFrom(form: FormData): Target | null {
	const communityId = String(form.get('community') ?? '');
	if (communityId) {
		if (!/^[0-9a-f-]{36}$/i.test(communityId)) return null;
		return { kind: 'community', communityId, label: String(form.get('label') ?? '').trim().toLowerCase().slice(0, 63) };
	}
	const name = String(form.get('name') ?? '').trim().toLowerCase().slice(0, 63);
	const domain = String(form.get('domain') ?? '').trim().toLowerCase();
	if (!name || !/^\.[a-z0-9.-]{3,200}$/.test(domain)) return null;
	return { kind: 'service', handle: `${name}${domain}` };
}

/** Back to /account with the result shown once. */
function done(sessionId: string, result: ChangeResult): never {
	flash(sessionId, result);
	redirect(303, '/account#handle');
}

export const actions: Actions = {
	/**
	 * Takes a name on a community's domain, or goes back to one from their own server. Checks what
	 * it can first, then sends the person to their server to allow this one change; the change
	 * itself happens when they come back (`handle/callback`). A server that will not grant the
	 * permission gets the name reserved and the steps to finish in its own settings.
	 */
	changeHandle: async (event) => {
		const user = signedIn(event);
		const form = await event.request.formData();
		const target = targetFrom(form);
		if (!target) return fail(400, { action: 'handle' as const, error: 'Choose a name first.' });
		const deps = changeDeps();
		const checked = await precheck(deps, user.did, target);
		if (!checked.ok) return fail(400, { action: 'handle' as const, error: checked.message, target });
		if (checked.handle === user.handle) return fail(400, { action: 'handle' as const, error: `${checked.handle} is already your handle.`, target });

		if (devAuthEnabled) done(user.sessionId, await changeHandle(deps, user.did, target, devPds()));

		let url: URL;
		try {
			url = await startHandleAuthorization(await getHandleOAuth(), { did: user.did, sessionId: user.sessionId, target });
		} catch (err) {
			if (err instanceof NeedsPermission && target.kind === 'community') done(user.sessionId, await reserveForManualChange(deps, user.did, target));
			if (err instanceof NeedsPermission) {
				done(user.sessionId, { ok: false, problem: 'needs-permission', message: 'Your account server does not let other apps change your handle. Change it in its own settings.' });
			}
			console.warn('[handles] could not start the authorization:', err instanceof Error ? err.message.slice(0, 200) : 'unknown');
			return fail(502, { action: 'handle' as const, error: 'We could not reach your account server. Nothing was changed. Try again in a minute.', target });
		}
		redirect(303, url.toString(), { external: true });
	},

	/** "Check it": after changing the handle in their own server's settings. */
	checkHandle: async (event) => {
		const user = signedIn(event);
		const communityId = String((await event.request.formData()).get('community') ?? '');
		if (!/^[0-9a-f-]{36}$/i.test(communityId)) return fail(400, { action: 'handle' as const, error: 'Choose a community.' });
		let resolved: string | null;
		try {
			resolved = await resolveCurrentHandle(user.did);
		} catch {
			return fail(502, { action: 'handle' as const, error: 'We could not look up your handle just now. Try again in a minute.' });
		}
		done(user.sessionId, await confirmManualChange(changeDeps(), user.did, communityId, resolved));
	},

	/** Gives up a name reserved for them that they have not made their handle. */
	releaseHandle: async (event) => {
		const user = signedIn(event);
		const communityId = String((await event.request.formData()).get('community') ?? '');
		if (!/^[0-9a-f-]{36}$/i.test(communityId)) return fail(400, { action: 'handle' as const, error: 'Choose a community.' });
		const service = communities();
		const held = service.memberHandle(communityId, user.did);
		if (held && held === user.handle) {
			return fail(400, { action: 'handle' as const, error: `${held} is your handle. Change to another one first.` });
		}
		if (held) await service.removeMemberHandle(communityId, user.did);
		return { action: 'handle' as const, released: held };
	},

	profile: async (event) => {
		const user = signedIn(event);
		const { values, errors } = parseProfile(await event.request.formData());
		if (Object.keys(errors).length) return fail(400, { action: 'profile' as const, values, errors });
		await updateProfile(sql, user.id, values);
		return { action: 'profile' as const, saved: true };
	},

	avatar: async (event) => {
		const user = signedIn(event);
		const file = (await event.request.formData()).get('avatar');
		if (!(file instanceof File)) return fail(400, { action: 'avatar' as const, error: 'Choose a picture to upload.' });
		try {
			await storeAvatar(sql, user.id, await processAvatar(new Uint8Array(await file.arrayBuffer())));
		} catch (err) {
			if (err instanceof AvatarError) return fail(400, { action: 'avatar' as const, error: err.message });
			throw err;
		}
		return { action: 'avatar' as const, saved: true };
	},

	removeAvatar: async (event) => {
		const user = signedIn(event);
		await removeAvatar(sql, user.id);
		return { action: 'avatar' as const, removed: true };
	},

	/** Ends one of their own sessions elsewhere: a community's, or another browser's. */
	endSession: async (event) => {
		const user = signedIn(event);
		const id = String((await event.request.formData()).get('session') ?? '');
		if (!/^[0-9a-f-]{36}$/i.test(id) || id === user.sessionId) return fail(400, { action: 'sessions' as const, error: 'Use Sign out for this browser.' });
		if (await deleteSessionById(sql, user.id, id)) await signedOut({ did: user.did, sessionId: id });
		return { action: 'sessions' as const, ended: true };
	},

	/** Asks their server again about their email: for someone who has just confirmed it there. */
	recheck: async (event) => {
		const user = signedIn(event);
		const oauth = await getOAuth();
		try {
			const { identity } = await describeAccount(oauth, await restoreSession(oauth, user.did));
			await completeSignIn(sql, identity, signInPolicy);
		} catch (err) {
			if (err instanceof BlockedError) error(403, err.message);
			if (!(err instanceof SignInError)) throw err;
			redirect(303, '/login?error=session-gone&returnTo=%2Faccount');
		}
		redirect(303, '/account');
	},

	/** Deletes what Dog Park keeps about them, and signs them out everywhere. */
	delete: async (event) => {
		const user = signedIn(event);
		const form = await event.request.formData();
		const typed = String(form.get('confirm') ?? '').trim().toLowerCase();
		const expected = (user.handle ?? user.did).toLowerCase();
		if (typed !== expected) return fail(400, { action: 'delete' as const, error: `Type ${expected} to confirm.` });
		await endOAuthSession(sql, user.did, (did) => getOAuth().then((oauth) => forgetSession(oauth, did)));
		await deleteAccountData(sql, user);
		await signedOut({ did: user.did, sessionId: null });
		clearCookie(event.cookies, 'session');
		redirect(303, '/');
	}
};
