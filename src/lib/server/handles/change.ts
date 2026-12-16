/**
 * Changing a person's handle to a name on a community's own domain (`sam.club.example.org`), or
 * back to one their account server hands out. The order keeps them from ever holding a handle that
 * does not resolve:
 *
 * 1. the community's domain is set up for handles, and they are a member of its home group;
 * 2. the name is reserved for their DID (`setMemberHandle`, which checks membership again in its
 *    own transaction and refuses a taken or reserved name);
 * 3. our own `/.well-known/atproto-did` answer for it names their DID;
 * 4. only then their PDS is asked to change it (`com.atproto.identity.updateHandle`);
 * 5. what we keep of their handle (accounts row, social profile) is brought up to date, but only
 *    with a handle that resolves both ways: their PDS's "done" is its own word, and anyone can run
 *    a PDS that says yes to `alice.example.org`.
 *
 * If 3 or 4 fails the reservation is undone: the name they had in that community before comes
 * back, or none. A PDS that will not grant the permission (`needs-permission`) is the one case
 * where the reservation stays, so the person can make the change in their server's own settings
 * and then press "check it" (`confirmManualChange`). Not when it would replace a name they already
 * have in that community: that one is their working handle until they change it themselves.
 *
 * Nothing here knows about OAuth or SvelteKit, so the tests drive it with fakes.
 */

import { checkDomain, CommunityError, handleLabelProblem, type CommunityService } from '@dogpark/communities';
import { isValidHandle } from './syntax.ts';

export type Communities = Pick<
	CommunityService,
	| 'byId'
	| 'setMemberHandle'
	| 'removeMemberHandle'
	| 'memberHandle'
	| 'memberHandlesOf'
	| 'memberHandleDomain'
	| 'handleFor'
	| 'isMember'
>;

/** What the person's own PDS is asked, through the session they authorized for this change. */
export interface HandlePds {
	updateHandle(handle: string): Promise<void>;
}

/** The PDS answered an error: its HTTP status and the XRPC error name, never its free text. */
export class PdsRefusal extends Error {
	constructor(
		readonly status: number,
		readonly code: string | null,
		readonly detail: string = ''
	) {
		super(`updateHandle refused: ${status}${code ? ` ${code}` : ''}`);
		this.name = 'PdsRefusal';
	}
}

export interface ChangeDeps {
	communities: Communities;
	/**
	 * Checks the handle the way a PDS will, over HTTPS (`https://<handle>/.well-known/atproto-did`),
	 * when this deployment can be reached that way. Absent in development.
	 */
	checkAnswer?: (handle: string, did: string) => Promise<boolean>;
	/**
	 * The handle the DID's document names now, checked both ways, or null. Absent only with
	 * `DEV_AUTH=1`, whose stand-in PDS changes nothing that could be resolved.
	 */
	resolveHandle?: (did: string) => Promise<string | null>;
	/** Writes the new handle where the app reads it (accounts row, social profile). */
	remember(did: string, handle: string): Promise<void>;
	log?: (line: string, fields?: Record<string, unknown>) => void;
}

export type Target = { kind: 'community'; communityId: string; label: string } | { kind: 'service'; handle: string };

export type ChangeProblem =
	| 'not-ready'
	| 'not-member'
	| 'invalid'
	| 'taken'
	| 'no-answer'
	| 'pds-refused'
	| 'needs-permission'
	| 'unreachable';

export type ChangeFailure = { ok: false; problem: ChangeProblem; message: string; handle?: string };
export type ChangeResult = { ok: true; handle: string } | ChangeFailure;

const fail = (problem: ChangeProblem, message: string, handle?: string): ChangeFailure => ({
	ok: false,
	problem,
	message,
	...(handle ? { handle } : {})
});

/** What can be checked before anyone is sent to their PDS: the domain, membership, the name. */
export async function precheck(deps: ChangeDeps, did: string, target: Target): Promise<ChangeResult> {
	if (target.kind === 'service') {
		return isValidHandle(target.handle) ? { ok: true, handle: target.handle } : fail('invalid', 'That is not a handle.');
	}
	const c = deps.communities.byId(target.communityId);
	const domain = deps.communities.memberHandleDomain(target.communityId);
	if (!c || !domain) return fail('not-ready', 'That community does not give handles on its domain right now.');
	const label = target.label.trim().toLowerCase();
	const handle = `${label}.${domain}`;
	const problem = handleLabelProblem(label);
	if (problem === 'reserved') return fail('taken', `${handle} is kept for the community itself.`, handle);
	// `checkDomain` is what `setMemberHandle` refuses by, so "free" here is never refused there.
	if (problem || !isValidHandle(handle) || !checkDomain(handle, []).ok) {
		return fail('invalid', 'Use letters, numbers and single dashes, starting and ending with a letter or number.');
	}
	if (!(await deps.communities.isMember(target.communityId, did))) {
		return fail('not-member', `Only members of ${c.name} can take a handle on ${domain}.`);
	}
	const holder = deps.communities.handleFor(handle);
	if (holder && holder !== did) return fail('taken', `Someone in ${c.name} already has ${handle}.`, handle);
	return { ok: true, handle };
}

/**
 * Reserves the name and checks it answers, then asks `pds`. On any failure after the reservation,
 * puts back what the person held in that community before.
 */
export async function changeHandle(deps: ChangeDeps, did: string, target: Target, pds: HandlePds): Promise<ChangeResult> {
	if (target.kind === 'service') {
		const checked = await precheck(deps, did, target);
		if (!checked.ok) return checked;
		const refused = await askPds(pds, target.handle);
		if (refused) return refused;
		const unresolved = await resolvesBothWays(deps, did, target.handle);
		if (unresolved) return unresolved;
		await settled(deps, did, target.handle, null);
		return { ok: true, handle: target.handle };
	}

	const reserved = await reserve(deps, did, target);
	if (!reserved.ok) return reserved;
	const { handle, undo } = reserved;

	const refused = await askPds(pds, handle);
	if (refused?.problem === 'needs-permission') return byHand(reserved);
	if (refused) {
		await undo();
		return refused;
	}
	// Kept reserved either way: their server may have made the change, and the name must keep answering.
	const unresolved = await resolvesBothWays(deps, did, handle);
	if (unresolved) return unresolved;
	await settled(deps, did, handle, target.communityId);
	return { ok: true, handle };
}

/**
 * Null when `handle` is what the DID's document names and resolves back to the DID. Otherwise a
 * failure, and what we keep is set to what does resolve, if anything does.
 */
async function resolvesBothWays(deps: ChangeDeps, did: string, handle: string): Promise<ChangeFailure | null> {
	if (!deps.resolveHandle) return null;
	let resolved: string | null = null;
	try {
		resolved = await deps.resolveHandle(did);
	} catch {
		resolved = null;
	}
	if (resolved === handle) return null;
	if (resolved) await deps.remember(did, resolved);
	return fail(
		'no-answer',
		`Your account server says it made the change, but ${handle} does not point to your account yet, so Dog Park keeps showing ${resolved ?? 'your old handle'} for now. Open this page again in a few minutes to see whether it has caught up.`,
		handle
	);
}

/**
 * Steps 1 to 3 alone, for a person whose PDS will not grant the permission: the name is theirs and
 * answers for them, ready for them to type into their server's settings. Never `ok`: their handle
 * has not changed yet.
 */
export async function reserveForManualChange(deps: ChangeDeps, did: string, target: Extract<Target, { kind: 'community' }>): Promise<ChangeFailure> {
	const reserved = await reserve(deps, did, target);
	return reserved.ok ? byHand(reserved) : reserved;
}

/** The person has to finish in their own server's settings: keeps the name for them, unless it took the place of one they use. */
async function byHand(reserved: Extract<Reserved, { ok: true }>): Promise<ChangeFailure> {
	const { handle, replaced } = reserved;
	if (!replaced) return fail('needs-permission', refusalText(new PdsRefusal(403, 'needs-permission'), handle), handle);
	await reserved.undo();
	return fail(
		'pds-refused',
		`Your account server does not let Dog Park change your handle, so you still have ${replaced}. To swap it, first change to another handle in your server's settings. Then give up ${replaced} here and pick the new name.`,
		handle
	);
}

/**
 * "Check it": the handle the person's DID document names now (`resolved`, already checked both
 * ways by the caller's resolver). When it is the name reserved for them, the change is done.
 */
export async function confirmManualChange(
	deps: ChangeDeps,
	did: string,
	communityId: string,
	resolved: string | null
): Promise<ChangeResult> {
	const reserved = deps.communities.memberHandle(communityId, did);
	if (!reserved) return fail('not-ready', 'Nothing is reserved for you in that community.');
	if (resolved !== reserved) {
		return fail('pds-refused', resolved ? `Not yet. Your account server still says ${resolved}.` : 'Not yet. Your handle does not resolve right now.', reserved);
	}
	await settled(deps, did, reserved, communityId);
	return { ok: true, handle: reserved };
}

/** `replaced`: the other name they had in the community until now. */
type Reserved = { ok: true; handle: string; replaced: string | null; undo: () => Promise<void> } | ChangeFailure;

async function reserve(deps: ChangeDeps, did: string, target: Extract<Target, { kind: 'community' }>): Promise<Reserved> {
	const checked = await precheck(deps, did, target);
	if (!checked.ok) return checked;
	const { communities } = deps;
	const before = communities.memberHandle(target.communityId, did);
	let handle: string;
	try {
		handle = await communities.setMemberHandle(target.communityId, did, target.label);
	} catch (err) {
		if (!(err instanceof CommunityError)) throw err;
		if (err.code === 'conflict') return fail('taken', `Someone already has ${checked.handle}.`, checked.handle);
		if (err.code === 'not-member') return fail('not-member', 'Only members of the community can take a handle on its domain.');
		if (err.code === 'domain-not-verified') return fail('not-ready', 'That community does not give handles on its domain right now.');
		return fail('invalid', 'That name cannot be a handle.');
	}

	const undo = async () => {
		if (before === handle) return;
		try {
			if (before) await communities.setMemberHandle(target.communityId, did, before.slice(0, before.indexOf('.')));
			else await communities.removeMemberHandle(target.communityId, did);
		} catch (err) {
			// They may have left meanwhile; then nothing of theirs should stay reserved.
			deps.log?.('handles: could not put back an earlier member handle', { error: err instanceof Error ? err.message : String(err) });
			await communities.removeMemberHandle(target.communityId, did);
		}
	};

	let answers = communities.handleFor(handle) === did;
	if (answers && deps.checkAnswer) {
		try {
			answers = await deps.checkAnswer(handle, did);
		} catch {
			answers = false;
		}
	}
	if (!answers) {
		await undo();
		return fail(
			'no-answer',
			`${handle} does not answer for you yet, so your account server would refuse it. The community's admins may need to check the domain's settings. Nothing was changed.`,
			handle
		);
	}
	return { ok: true, handle, replaced: before && before !== handle ? before : null, undo };
}

/** The PDS's answer as a problem in plain words, or null when it made the change. */
async function askPds(pds: HandlePds, handle: string): Promise<ChangeFailure | null> {
	try {
		await pds.updateHandle(handle);
		return null;
	} catch (err) {
		if (!(err instanceof PdsRefusal)) {
			return fail('unreachable', 'We could not reach your account server. Nothing was changed. Try again in a minute.', handle);
		}
		return fail(err.code === 'needs-permission' ? 'needs-permission' : 'pds-refused', refusalText(err, handle), handle);
	}
}

export function refusalText(err: PdsRefusal, handle: string): string {
	if (err.code === 'needs-permission') {
		return 'Your account server did not let Dog Park change your handle. You can change it yourself in its settings.';
	}
	if (err.code === 'HandleNotAvailable') return `Your account server says ${handle} is already in use there. Nothing was changed.`;
	if (err.code === 'InvalidHandle' || err.code === 'UnsupportedDomain') {
		return `Your account server does not accept ${handle} as a handle. Nothing was changed.`;
	}
	if (err.status === 429) return 'Your account server says you have changed your handle too often. Try again tomorrow. Nothing was changed.';
	if (/did not resolve/i.test(err.detail)) {
		return `Your account server could not see ${handle} pointing to you. Nothing was changed. Try again in a few minutes.`;
	}
	return 'Your account server refused the change. Nothing was changed.';
}

/**
 * The change stands: the names they held in other communities are given up (a handle is held only
 * to be used), and the app shows the new one at once.
 */
async function settled(deps: ChangeDeps, did: string, handle: string, keep: string | null): Promise<void> {
	for (const held of deps.communities.memberHandlesOf(did)) {
		if (held.communityId !== keep) await deps.communities.removeMemberHandle(held.communityId, did);
	}
	await deps.remember(did, handle);
}
