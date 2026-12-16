/**
 * Sign-up as this install is configured (CLAUDE.md, "Signing in"):
 * - `turnstile`: both Turnstile keys and the PDS admin password are set; the form passes
 *   Turnstile and `/signup/code` mints a one-use invite code;
 * - `invite`: no Turnstile keys (a self-hosted install), or `SIGNUP_INVITE_ONLY=1` (what to set when
 *   spam gets through); the person brings an invite code from a site admin (`/admin/invites`);
 * - `closed`: Turnstile keys without the admin password to mint codes with, which is a mistake in
 *   the settings. Sign-up is never open with no check at all.
 *
 * With `SIGNUP_COUNTRIES`, `turnstile` is only for addresses in those countries. Anyone else asks
 * for an account (`requests.ts`), and whoever runs the community they came from decides, once a
 * site admin has allowed that community to; until then site admins do.
 */

import { building } from '$app/env';
import { PDS_ADMIN_PASSWORD, PDS_HANDLE_DOMAIN, PDS_URL, SIGNUP_COUNTRIES, SIGNUP_INVITE_ONLY, SIGNUPS_PER_DAY, TURNSTILE_SECRET_KEY, TURNSTILE_SITE_KEY } from '$app/env/private';
import { countryName } from '#lib/platform/countries.ts';
import { platformHost, publicUrl, socialEnabled } from '../config.ts';
import { sql } from '../db/index.ts';
import { mailConfigured, sendMail } from '../mail.ts';
import { operator } from '../operator.ts';
import { pdsAdmin } from '../pds.ts';
import { communities } from '../site.ts';
import { createRateLimiter, mintSignupCode } from './code.ts';
import { loadCountries, type Countries } from './country.ts';
import { ask, decide, type AskInput, type Decision } from './requests.ts';

export type SignupMode = 'turnstile' | 'invite' | 'closed';

const hasKeys = TURNSTILE_SITE_KEY !== '' || TURNSTILE_SECRET_KEY !== '';

export const signupMode: SignupMode = !hasKeys || SIGNUP_INVITE_ONLY === '1'
	? 'invite'
	: TURNSTILE_SITE_KEY && TURNSTILE_SECRET_KEY && PDS_ADMIN_PASSWORD
		? 'turnstile'
		: 'closed';

if (signupMode === 'closed') {
	console.error('[signup] closed: Turnstile needs TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY and PDS_ADMIN_PASSWORD together');
}

export const turnstileSiteKey = TURNSTILE_SITE_KEY;
export const handleDomain = PDS_HANDLE_DOMAIN;
/** Where the browser makes the account: our PDS answers CORS for createAccount. */
export const pdsUrl = PDS_URL;

/** Whether some people have to ask for an account. */
export const approvalsOn = signupMode === 'turnstile' && SIGNUP_COUNTRIES.length > 0;

/** Without its list the server cannot tell where anyone is, so everyone asks: sign-up never opens by failing. */
let countries: Countries | null = null;
if (approvalsOn && !building) {
	try {
		countries = loadCountries();
	} catch (error) {
		console.error('[signup] the list of countries could not be read, so every new account needs approval', error instanceof Error ? error.message : '');
	}
}

/** Two letters, or null when the list does not say. */
export const countryOf = (address: string | null): string | null => countries?.of(address) ?? null;

export function needsApproval(address: string | null): boolean {
	if (!approvalsOn) return false;
	const country = countryOf(address);
	return !country || !SIGNUP_COUNTRIES.includes(country);
}

// Ten tries in ten minutes per address: a person who mistypes gets several, a script does not.
const limiter = createRateLimiter({ max: 10, windowMs: 10 * 60_000 });
const DAY = 24 * 60 * 60_000;
const daily = {
	// Twenty people can join from one venue's Wi-Fi in a day.
	perAddress: createRateLimiter({ max: 20, windowMs: DAY }),
	total: createRateLimiter({ max: SIGNUPS_PER_DAY, windowMs: DAY })
};

export async function mintCode(bodyText: string, remoteIp: string | null) {
	const result = await mintSignupCode(
		{ pdsUrl: PDS_URL, handleDomain: PDS_HANDLE_DOMAIN, turnstileSecret: TURNSTILE_SECRET_KEY, platformHost, terms: operator?.terms ?? null, pdsAdmin, needsApproval, limiter, daily },
		bodyText,
		remoteIp
	);
	if (!result.ok && result.reason === 'full-today') console.warn('[signup] a daily limit on new accounts was reached (SIGNUPS_PER_DAY, or 20 from one address)');
	return result;
}

const askDaily = {
	// Phone networks in many countries put a whole neighborhood behind one address.
	perAddress: createRateLimiter({ max: 10, windowMs: DAY }),
	perCommunity: createRateLimiter({ max: 50, windowMs: DAY })
};
/** The operator hears about requests only site admins can answer at most once an hour. */
const operatorMail = createRateLimiter({ max: 1, windowMs: 60 * 60_000 });

/** Takes a request for an account and tells whoever decides. `community` is the one that sent the person, if any. */
export async function askForAccount(input: AskInput, remoteIp: string | null, community: { id: string; name: string } | null) {
	const country = countryOf(remoteIp);
	const result = await ask(
		{ db: sql, turnstileSecret: TURNSTILE_SECRET_KEY, platformHost, terms: operator?.terms ?? null, mail: mailConfigured, limiter, daily: askDaily },
		input,
		{ address: remoteIp, country, communityId: community?.id ?? null }
	);
	if (result.ok) {
		// The request is kept either way: the list it is on is what counts, not the message about it.
		const answeredThere = community && communities().core.row(community.id)?.approvesSignups;
		await (answeredThere ? tellAdmins(community.id, `From ${countryName(country)}`) : tellOperator(community?.name ?? null)).catch((error: unknown) =>
			console.error('[signup] nobody could be told of a request for an account', error instanceof Error ? error.message : '')
		);
	}
	return result;
}

/**
 * A notification, in the community's app, for everyone who can answer. It carries nothing the person
 * wrote: notifications stay longer than requests do.
 */
async function tellAdmins(communityId: string, preview: string): Promise<void> {
	const community = communities().all().find((c) => c.id === communityId);
	const groupDid = community?.homeGroupDid;
	if (!socialEnabled || !community || !groupDid) return;
	const [{ socialRuntime }, { holdersOf }] = await Promise.all([import('../social/runtime.ts'), import('@dogpark/api')]);
	const { index } = await socialRuntime();
	const at = Date.now();
	await index.notify(
		(await holdersOf(index, groupDid, 'manageGroup')).map((recipientDid) => ({
			recipientDid,
			kind: 'accountRequest',
			actorDid: '',
			groupDid,
			subjectUri: community.slug,
			preview,
			createdAt: at
		}))
	);
}

/** The community's name, if any, is not put in the mail: anyone can name a community anything. */
async function tellOperator(fromCommunity: string | null): Promise<void> {
	if (!operator || !mailConfigured || !operatorMail.take('all')) return;
	const where = fromCommunity === null ? 'on Dog Park itself, not for a community' : 'through a community that cannot approve requests itself';
	await sendMail({
		to: operator.support,
		subject: 'Someone is asking for a Dog Park account',
		text: `Someone outside the countries sign-up is open to has asked for an account ${where}.\n\nAnswer them, and anyone else waiting: ${publicUrl}/admin/requests\n\nYou get this at most once an hour.\n`
	});
}

/**
 * A person's own link: always on the platform's host, never a community's own domain, whose owner
 * is not us. Making the account happens there anyway.
 */
export function requestLink(token: string): string {
	return `${publicUrl}/signup?request=${token}`;
}

/** Answers a request. The message says what happened, for whoever pressed the button. Throws `DecisionError`. */
export async function answerRequest(input: Decision): Promise<string> {
	const { name, email, token, communityId } = await decide({ db: sql, pdsAdmin }, input);
	if (!input.approve) return `Declined ${name}. Their link now says so.`;
	if (!email) return `${name} can now make an account. They will see that on the page they asked from.`;
	const place = (communityId && communities().all().find((c) => c.id === communityId)?.name) || 'Dog Park';
	const sent = await sendMail({
		to: email,
		subject: `You can now make your ${place} account`,
		text: `The people who run ${place} said yes to your request.\n\nMake your account here:\n${requestLink(token)}\n\nThe link works for 30 days and makes one account. If you did not ask for one, ignore this message.\n`
	});
	return sent ? `${name} can now make an account. We emailed them.` : `${name} can now make an account, but the email did not go out. They will see it on the page they asked from.`;
}
