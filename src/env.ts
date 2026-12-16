/**
 * Every environment variable the app reads, with its validation. App code imports them from
 * `$app/env/private` / `$app/env/public`; nothing in `src/` reads `process.env` directly.
 * `.env.example` documents the same list for people. Scripts under `scripts/` read `process.env`
 * themselves, because they run outside SvelteKit.
 */

import { building, dev } from '$app/env';
import { defineEnvVars } from '@sveltejs/kit/env';
import * as v from 'valibot';
import { TEST_SECRET_KEYS, TEST_SITE_KEYS } from '#lib/server/signup/turnstile.ts';

/** Required when the server starts, absent while `vite build` analyses the app. */
const required = (message: string) =>
	building ? v.optional(v.string(), '') : v.pipe(v.string(message), v.minLength(1, message));

const optional = (fallback = '') => v.optional(v.string(), fallback);

/** Empty, or an http(s) URL. */
const optionalUrl = () =>
	v.pipe(
		optional(),
		v.check(
			(value) => value === '' || /^https?:\/\/[^/]/.test(value),
			'must be an http:// or https:// URL'
		)
	);

const commaList = (fallback: string) =>
	v.pipe(
		v.optional(v.string(), fallback),
		v.transform((value) =>
			value
				.split(',')
				.map((item) => item.trim().toLowerCase())
				.filter(Boolean)
		)
	);

/** Optional, and never one of Cloudflare's test keys in a production server. */
const testKeyRefused = (testKeys: ReadonlySet<string>) =>
	v.pipe(
		optional(),
		v.check((value) => dev || building || !testKeys.has(value), "is one of Cloudflare's test keys, which pass every check; set the real key")
	);

export const variables = defineEnvVars({
	DATABASE_URL: {
		description: 'Postgres connection string for the webapp database.',
		schema: required('DATABASE_URL is required')
	},
	PUBLIC_URL: {
		description:
			'The platform\'s origin, without a trailing slash (https://dogpark.space). Its host is the platform\'s; ' +
			'communities answer at <slug>.<that host>. It is the base of the one OAuth client_id and redirect URI.',
		schema: v.pipe(
			required('PUBLIC_URL is required'),
			v.transform((value) => value.replace(/\/+$/, ''))
		)
	},
	APP_SECRET: {
		description:
			'At least 32 random bytes (hex or base64). Seals stored OAuth sessions; changing it signs everyone out.',
		schema: required('APP_SECRET is required')
	},
	OAUTH_PRIVATE_JWK: {
		description:
			'The ES256 private JWK (JSON) this site signs OAuth client assertions with, or {"keys":[newest, older…]} while rotating (the first signs, all are published). `bun run secrets:generate` makes one.',
		schema: optional()
	},
	PDS_URL: {
		description: "Dog Park's own PDS, where new accounts are made.",
		schema: v.pipe(
			optional('https://pds.dogpark.space'),
			v.transform((value) => value.replace(/\/+$/, ''))
		)
	},
	PDS_HANDLE_DOMAIN: {
		description: 'The domain new handles are made under, with its leading dot. Its own level, so a person\'s handle can never be a community\'s host.',
		schema: optional('.pack.dogpark.space')
	},
	PDS_ADMIN_PASSWORD: {
		description:
			'The admin password of our PDS (basic auth for com.atproto.admin.*), the same value the PDS has. Secret. ' +
			'For an install whose PDS needs an invite code to sign up: with this set, site admins make codes at /admin/invites. Empty: that page does not exist.',
		schema: optional()
	},
	PLC_URL: {
		description: 'The PLC directory used to resolve did:plc identities.',
		schema: v.pipe(
			optional('https://plc.directory'),
			v.transform((value) => value.replace(/\/+$/, ''))
		)
	},
	TRUSTED_EMAIL_ISSUERS: {
		description:
			'Comma-separated OAuth issuer origins whose word about an account email is believed. ' +
			"Only accounts from these, on the issuer's own origin (or *.host.bsky.network for https://bsky.social), can become a site admin through ADMIN_EMAILS. " +
			'Empty means PDS_URL plus https://bsky.social.',
		schema: commaList('')
	},
	TURNSTILE_SITE_KEY: {
		description:
			'Cloudflare Turnstile site key for /signup (public; the page shows it). With TURNSTILE_SECRET_KEY and PDS_ADMIN_PASSWORD set, ' +
			'sign-up passes Turnstile and the site mints a one-use invite code. Empty: the form asks for an invite code instead. ' +
			"In development use Cloudflare's test key 1x00000000000000000000AA; a production server refuses to start with a test key.",
		schema: testKeyRefused(TEST_SITE_KEYS)
	},
	TURNSTILE_SECRET_KEY: {
		description: "Cloudflare Turnstile secret key, checked at siteverify. Secret. Development: 1x0000000000000000000000000000000AA.",
		schema: testKeyRefused(TEST_SECRET_KEYS)
	},
	SIGNUP_INVITE_ONLY: {
		description: '1: /signup asks for an invite code from a site admin (/admin/invites) even with Turnstile set. The switch for when spam gets through.',
		schema: v.optional(v.picklist(['', '0', '1'], 'SIGNUP_INVITE_ONLY must be 1 or 0'), '')
	},
	SIGNUPS_PER_DAY: {
		description: 'How many new accounts /signup allows in a day, everyone together (default 100, the emails a day Resend sends for free).',
		schema: v.pipe(optional('100'), v.transform((value) => Number(value || '100')), v.integer('SIGNUPS_PER_DAY must be a whole number'), v.minValue(1, 'SIGNUPS_PER_DAY must be at least 1; to close sign-up, set SIGNUP_INVITE_ONLY=1'))
	},
	SIGNUP_COUNTRIES: {
		description:
			'The countries /signup is open to, as two-letter codes (US,PR). From anywhere else, or where we cannot tell, a person asks for an account, ' +
			'and the admins of the community they came from say yes or no (site admins, when they came to the platform itself). Empty: open to every country.',
		schema: v.pipe(
			commaList(''),
			v.transform((codes) => codes.map((code) => code.toUpperCase())),
			v.check((codes) => codes.every((code) => /^[A-Z]{2}$/.test(code)), 'SIGNUP_COUNTRIES must be two-letter country codes, separated by commas')
		)
	},
	RESEND_API_KEY: {
		description: 'A Resend API key (resend.com), to write to people whose request for an account was approved. Secret. Empty: no mail is sent, and they look at their own link.',
		schema: optional()
	},
	MAIL_FROM: {
		description: 'Who that mail is from: an address on a domain verified at Resend.',
		schema: optional('Dog Park <noreply@dogpark.space>')
	},
	ADMIN_EMAILS: {
		description:
			'Comma-separated emails that become a site admin when they sign in with an email confirmed by a trusted issuer.',
		schema: commaList('')
	},
	SELF_HOSTED: {
		description:
			'1 on a server you run for your own community: no limits at all, and site admins may make as many communities as they like. Empty on the hosted platform.',
		schema: v.optional(v.picklist(['', '1'], 'SELF_HOSTED must be 1 or empty'), '')
	},
	SELF_HOSTED_OPEN_START: {
		description:
			'1 lets anyone who signs in start a community on a self-hosted install (three each). Empty: only site admins can. Ignored on the hosted platform, where anyone can.',
		schema: v.optional(v.picklist(['', '1'], 'SELF_HOSTED_OPEN_START must be 1 or empty'), '')
	},
	SITE_ADMIN_DIDS: {
		description: 'Comma-separated DIDs that become a site admin when they sign in. The sign-in proves the DID.',
		// Not lowercased: a DID is compared exactly.
		schema: v.pipe(
			v.optional(v.string(), ''),
			v.transform((value) => value.split(',').map((item) => item.trim()).filter(Boolean))
		)
	},
	// --- Custom domains (Fly's certificate API; docs/custom-domains.md) ----------------------
	FLY_CERTS_TOKEN: {
		description:
			'A Fly token for this app only, with which the app adds, checks and removes custom domains’ certificates on itself. Secret. Empty: custom domains cannot be added.',
		schema: optional()
	},
	FLY_APP_NAME: {
		description: 'The Fly app the certificates are added to. Fly sets it on every machine.',
		schema: optional()
	},
	FLY_API_URL: {
		description: 'The Machines API. Default https://api.machines.dev.',
		schema: optionalUrl()
	},

	DEV_AUTH: {
		description:
			'Set to 1 to enable /dev/login (sign in as any email without a PDS). Ignored in production builds.',
		schema: optional()
	},

	// --- The social space (packages/api, mounted by src/lib/server/social/runtime.ts) ------
	// None of these is required for the site to start. With SOCIAL_ENABLED off nothing reads them;
	// with it on, a missing one the live gateway needs makes the social space fail to start (its
	// routes answer 503 and the log says which), while the rest of the site keeps serving.
	SOCIAL_ENABLED: {
		description:
			'1 or 0: whether the community apps (groups, posts, chats, events) are on. Empty means on in development and off in a production build.',
		schema: v.optional(
			v.picklist(['', '0', '1', 'true', 'false'], 'SOCIAL_ENABLED must be 1, 0, true or false'),
			''
		)
	},
	GROUP_HOST_URL: {
		description:
			'Origin of the group host (https://groups.dogpark.space). Required for the social space unless DEV_AUTH=1.',
		schema: optionalUrl()
	},
	GROUP_HOST_DID: {
		description:
			'The group host’s DID (did:web:groups.dogpark.space). Required for the social space unless DEV_AUTH=1.',
		schema: v.pipe(
			optional(),
			v.check((value) => value === '' || value.startsWith('did:'), 'GROUP_HOST_DID must be a DID')
		)
	},
	GROUP_HANDLE_DOMAIN: {
		description: 'The domain group handles are made under, with its leading dot. Default .groups.dogpark.space.',
		schema: optional()
	},
	SERVICE_ACCOUNT_HANDLE: {
		description:
			'Handle of the account that reads every group for the index (app.dogpark.space). Required for the social space unless DEV_AUTH=1.',
		schema: optional()
	},
	SERVICE_ACCOUNT_PASSWORD: {
		description:
			'Password of that account (its own, set by `bun scripts/deploy.ts --execute accounts`). Secret. Required for the social space unless DEV_AUTH=1.',
		schema: optional()
	},
	SITE_DID_PRIVATE_JWK: {
		description:
			'The key the site vouches for its members with on the closed group host: one ES256 private JWK on one line, never OAUTH_PRIVATE_JWK (scripts/secrets.ts makes it). Its public half is served at /.well-known/did.json. Secret. Empty: only the group host’s operators start groups.',
		schema: v.pipe(
			optional(),
			v.check((value) => {
				if (value === '') return true;
				try {
					const jwk = JSON.parse(value) as Record<string, unknown>;
					return jwk.kty === 'EC' && jwk.crv === 'P-256' && typeof jwk.d === 'string';
				} catch {
					return false;
				}
			}, 'SITE_DID_PRIVATE_JWK must be an ES256 (P-256) private JWK on one line')
		)
	},
	SYNC_NOTIFY_URL: {
		description:
			'Origin the group host calls when a space changes. Empty means PUBLIC_URL; set it when the host reaches this server another way (a local network).',
		schema: optionalUrl()
	},
	MEDIA_DRIVER: {
		description:
			'Where uploaded files are kept: s3 (the bucket below) or fs (MEDIA_FS_DIR). Empty means s3 in a production build, fs in development.',
		schema: v.optional(v.picklist(['', 's3', 'fs'], 'MEDIA_DRIVER must be s3 or fs'), '')
	},
	MEDIA_FS_DIR: {
		description: 'With MEDIA_DRIVER=fs, the directory files are kept in. Default .data/media.',
		schema: optional()
	},
	BUCKET_NAME: {
		description: 'With MEDIA_DRIVER=s3, the bucket. Set by `fly storage create` along with the four below.',
		schema: optional()
	},
	AWS_ENDPOINT_URL_S3: {
		description: 'The S3 endpoint of the bucket (https://fly.storage.tigris.dev).',
		schema: optionalUrl()
	},
	AWS_REGION: {
		description: 'The bucket’s region. Default auto.',
		schema: optional()
	},
	AWS_ACCESS_KEY_ID: {
		description: 'Access key of the bucket. Secret.',
		schema: optional()
	},
	AWS_SECRET_ACCESS_KEY: {
		description: 'Secret key of the bucket. Secret.',
		schema: optional()
	},
	FFMPEG_PATH: {
		description: 'ffmpeg, which compresses video and audio uploads. Default ffmpeg on the PATH.',
		schema: optional()
	},
	FFPROBE_PATH: {
		description: 'ffprobe, which reads what a video or audio upload is. Default ffprobe on the PATH.',
		schema: optional()
	},
	HEIF_DEC_PATH: {
		description:
			'libheif’s heif-dec, which decodes iPhone HEIC photos. Default heif-dec on the PATH; without it such photos are refused.',
		schema: optional()
	},
	VAPID_PUBLIC_KEY: {
		description: 'Web Push: the VAPID public key (base64url). Empty turns push off.',
		schema: optional()
	},
	VAPID_PRIVATE_KEY: {
		description: 'Web Push: the VAPID private key (base64url). Secret. Empty turns push off.',
		schema: optional()
	},
	VAPID_SUBJECT: {
		description: 'Web Push: the contact push services may write to. Default mailto:dev@dogpark.space.',
		schema: optional()
	},
	MAP_TILE_URL: {
		description:
			'Map tiles the server fetches for the area picker, with {z}, {x} and {y}. Default OpenStreetMap’s; its usage policy applies.',
		schema: optional()
	},
	MAP_ATTRIBUTION: {
		description: 'The credit shown on every map for those tiles. Default © OpenStreetMap contributors.',
		schema: optional()
	},
	// --- Other deployments (docs/federation.md) -----------------------------------------------
	FEDERATION: {
		description:
			'0 turns off groups across deployments: members here cannot add groups of other deployments, and theirs cannot join groups here. Anything else, or empty, leaves it on.',
		schema: optional()
	},
	FEDERATION_PEERS: {
		description:
			'Hosts of the deployments whose communities are listed to members here, separated by commas (dogpark.space). Any other deployment’s groups can still be added by address.',
		schema: optional()
	}
});
