/**
 * Asking for an account, for people whose address is in a country sign-up is not open to
 * (`SIGNUP_COUNTRIES`). They say who they are; the people who run the community they came from
 * decide (site admins, when they came to the platform itself); a yes makes the single-use code
 * their own link then shows them the sign-up form with. Nothing here touches SvelteKit.
 *
 * The email address is used once, to say yes, and is gone as soon as somebody has decided. Those
 * who decide never see it (the privacy notice says so). Requests go after 30 days.
 */

import { randomBytes } from 'node:crypto';
import { countryName } from '#lib/platform/countries.ts';
import { addressKey } from '../address.ts';
import { PdsAdminError, type PdsAdmin } from '../atproto/pds-admin.ts';
import { isUuid } from '../core/accounts.ts';
import { recordAudit } from '../core/audit.ts';
import { inTransaction, type Db } from '../db/client.ts';
import type { RateLimiter } from './code.ts';
import { verifyTurnstile, type TurnstileRefusal } from './turnstile.ts';

export const MAX_NAME = 60;
export const MAX_NOTE = 500;
const MAX_EMAIL = 254;
const KEEP_DAYS = 30;

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

export interface AskInput {
	name: string;
	email: string;
	note: string;
	token: string;
	/** The version agreed to, or null with the box unchecked. */
	terms: string | null;
}

export type AskField = 'name' | 'email' | 'note';
export type AskRefusal = 'terms' | 'too-many' | 'full-today' | TurnstileRefusal;

export interface AskDeps {
	db: Db;
	turnstileSecret: string;
	platformHost: string;
	terms: string | null;
	/** Whether an answer can be mailed. Where it cannot, no address is asked for. */
	mail: boolean;
	/** Tries, per address. */
	limiter: RateLimiter;
	/** Requests taken in a day: from one address, and for one community. They bound what its admins are sent. */
	daily: { perAddress: RateLimiter; perCommunity: RateLimiter };
	fetch?: typeof fetch;
}

/** What is wrong with each field, by name. Empty when nothing is. */
export function checkAsk(input: AskInput, mail: boolean): Partial<Record<AskField, string>> {
	const wrong: Partial<Record<AskField, string>> = {};
	const name = oneLine(input.name);
	const note = input.note.trim();
	if (!name || name.length > MAX_NAME) wrong.name = `Tell them your name, in up to ${MAX_NAME} characters.`;
	if (mail && (input.email.length > MAX_EMAIL || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email.trim()))) wrong.email = 'Enter the email to send the answer to.';
	if (note.length < 10) wrong.note = 'Say a little more, so they can tell who you are.';
	else if (note.length > MAX_NOTE) wrong.note = `Keep it to ${MAX_NOTE} characters.`;
	return wrong;
}

export async function ask(
	deps: AskDeps,
	input: AskInput,
	from: { address: string | null; country: string | null; communityId: string | null }
): Promise<{ ok: true; token: string } | { ok: false; fields: Partial<Record<AskField, string>> } | { ok: false; reason: AskRefusal }> {
	const key = addressKey(from.address) ?? 'unknown';
	if (!deps.limiter.take(key)) return { ok: false, reason: 'too-many' };
	const fields = checkAsk(input, deps.mail);
	if (Object.keys(fields).length) return { ok: false, fields };
	if (deps.terms !== null && input.terms !== deps.terms) return { ok: false, reason: 'terms' };
	const check = await verifyTurnstile({
		secret: deps.turnstileSecret,
		token: input.token,
		remoteIp: from.address,
		hostname: deps.platformHost,
		...(deps.fetch ? { fetch: deps.fetch } : {})
	});
	if (!check.ok) return { ok: false, reason: check.reason };
	// The address first, so that one past its own share cannot use up the community's.
	if (!deps.daily.perAddress.take(key) || !deps.daily.perCommunity.take(from.communityId ?? '')) return { ok: false, reason: 'full-today' };

	const token = randomBytes(32).toString('base64url');
	await deps.db`
		INSERT INTO signup_requests (token, community_id, name, email, note, country)
		VALUES (
			${token}, ${from.communityId}, ${oneLine(input.name)}, ${deps.mail ? input.email.trim() : null},
			${input.note.trim()}, ${from.country ?? 'ZZ'}
		)
	`;
	return { ok: true, token };
}

/** What the person's own link shows: the answer, and the code once it is yes. */
export async function requestByToken(
	db: Db,
	token: string | null
): Promise<{ status: 'pending' | 'approved' | 'declined'; code: string | null; communityId: string | null } | null> {
	if (!token || !TOKEN_SHAPE.test(token)) return null;
	const [row] = await db<{ status: 'pending' | 'approved' | 'declined'; code: string | null; communityId: string | null }[]>`
		SELECT status, invite_code AS code, community_id FROM signup_requests WHERE token = ${token}
	`;
	return row ?? null;
}

/** A request as those who decide see it: everything but the email address. */
export interface RequestView {
	id: string;
	name: string;
	note: string;
	country: string;
	createdAt: Date;
	/** The community's slug and name, or null when the request came to the platform itself. */
	community: { slug: string; name: string } | null;
}

/** The requests waiting for an answer, oldest first: one community's, or everyone's for a site admin. */
export async function waitingRequests(db: Db, whose: { communityId: string } | 'all'): Promise<RequestView[]> {
	const rows = await db<(Omit<RequestView, 'community'> & { slug: string | null; communityName: string | null })[]>`
		SELECT r.id, r.name, r.note, r.country, r.created_at, c.slug, c.name AS community_name
		FROM signup_requests r LEFT JOIN communities c ON c.id = r.community_id
		WHERE r.status = 'pending' ${whose === 'all' ? db`` : db`AND r.community_id = ${whose.communityId}`}
		ORDER BY r.created_at LIMIT 200
	`;
	return rows.map(({ slug, communityName, ...r }) => ({
		...r,
		country: countryName(r.country),
		community: slug ? { slug, name: communityName ?? slug } : null
	}));
}

/** A refusal in words for the person who pressed the button. */
export class DecisionError extends Error {}

export interface Decision {
	requestId: string;
	approve: boolean;
	/** The account of whoever decided. */
	actorId: string;
	/** The community they run, the only one whose requests they may answer, or 'all' for a site admin. */
	whose: { communityId: string } | 'all';
}

/**
 * Answers a request. A yes makes the code first and stores it with the answer, so nobody is told
 * yes without one, and takes one of the day's new accounts: somebody who lets everybody in cannot
 * go past what the server allows.
 */
export async function decide(
	deps: { db: Db; pdsAdmin: Pick<PdsAdmin, 'createInviteCode'>; perDay: RateLimiter },
	input: Decision
): Promise<{ name: string; email: string | null; token: string; communityId: string | null }> {
	return inTransaction(deps.db, async (tx) => {
		const [row] = isUuid(input.requestId)
			? await tx<{ id: string; token: string; name: string; email: string | null; country: string; communityId: string | null; slug: string | null; status: string }[]>`
					SELECT r.id, r.token, r.name, r.email, r.country, r.community_id, r.status,
					       (SELECT slug FROM communities c WHERE c.id = r.community_id) AS slug
					FROM signup_requests r
					WHERE r.id = ${input.requestId} ${input.whose === 'all' ? tx`` : tx`AND r.community_id = ${input.whose.communityId}`}
					FOR UPDATE
				`
			: [];
		if (!row) throw new DecisionError('That request is gone. They are deleted after 30 days.');
		if (row.status !== 'pending') throw new DecisionError(`Someone has already answered ${row.name}.`);

		let code: string | null = null;
		if (input.approve) {
			if (!deps.perDay.take('all')) throw new DecisionError('This server has made as many new accounts as it allows in a day. Approve them tomorrow.');
			try {
				code = await deps.pdsAdmin.createInviteCode(1);
			} catch (error) {
				if (!(error instanceof PdsAdminError)) throw error;
				throw new DecisionError('The account server did not answer. Try again in a minute.');
			}
			// Listed with the other codes at /admin/invites, which shows who let them in and the account it
			// became. The person's name stays out of it and of the audit log: those outlive the request.
			await tx`
				INSERT INTO pds_invites (code, use_count, note, created_by)
				VALUES (${code}, 1, ${`Approved request from ${countryName(row.country)}${row.slug ? ` for ${row.slug}` : ''}`}, ${input.actorId})
			`;
		}
		await tx`
			UPDATE signup_requests
			SET status = ${input.approve ? 'approved' : 'declined'}, invite_code = ${code}, email = NULL, decided_by = ${input.actorId}, decided_at = now()
			WHERE id = ${row.id}
		`;
		await recordAudit(tx, {
			actorId: input.actorId,
			action: input.approve ? 'signup.approve' : 'signup.decline',
			detail: { country: row.country, community: row.slug }
		});
		return { name: row.name, email: row.email, token: row.token, communityId: row.communityId };
	});
}

/** Housekeeping: 30 days after they were answered, or asked when nobody did. */
export async function deleteOldRequests(db: Db): Promise<void> {
	await db`DELETE FROM signup_requests WHERE coalesce(decided_at, created_at) < now() - make_interval(days => ${KEEP_DAYS})`;
}
