/**
 * The client's signing keys, from OAUTH_PRIVATE_JWK: one ES256 private JWK with a `kid`, or
 * `{ "keys": [...] }` of several. New sign-ins sign with the first; every key keeps working for the
 * sessions that started with it, and every key's public half is published at /oauth/jwks.json.
 *
 * Rotating: put the new key first and keep the old one after it, deploy, and drop the old one
 * once the sessions that used it have lapsed (a refresh token lives up to a few months).
 */

import { JoseKey } from '@atproto/jwk-jose';

export interface PublicJwk {
	kty: 'EC';
	crv: 'P-256';
	x: string;
	y: string;
	kid: string;
	alg: 'ES256';
	use: 'sig';
}

export interface ClientKeys {
	keys: JoseKey[];
	/** What /oauth/jwks.json serves: public members only, built field by field. */
	jwks: { keys: PublicJwk[] };
}

const B64URL = /^[A-Za-z0-9_-]+$/;

function checkJwk(value: unknown, index: number): Record<string, string> {
	const where = `OAUTH_PRIVATE_JWK key ${index + 1}`;
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${where} is not a JSON object.`);
	const jwk = value as Record<string, unknown>;
	if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') throw new Error(`${where} must be an EC P-256 (ES256) key.`);
	if (jwk.alg !== undefined && jwk.alg !== 'ES256') throw new Error(`${where} has alg ${String(jwk.alg)}, not ES256.`);
	for (const field of ['x', 'y', 'd'] as const) {
		if (typeof jwk[field] !== 'string' || !B64URL.test(jwk[field] as string)) {
			throw new Error(`${where} is missing "${field}"${field === 'd' ? ' (it must be the private key)' : ''}.`);
		}
	}
	if (typeof jwk.kid !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(jwk.kid)) {
		throw new Error(`${where} needs a "kid" of letters, digits, dot, dash or underscore.`);
	}
	return {
		kty: 'EC',
		crv: 'P-256',
		x: jwk.x as string,
		y: jwk.y as string,
		d: jwk.d as string,
		kid: jwk.kid,
		alg: 'ES256'
	};
}

export async function parseClientKeys(raw: string): Promise<ClientKeys> {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new Error('OAUTH_PRIVATE_JWK is not valid JSON.');
	}
	const list =
		parsed && typeof parsed === 'object' && Array.isArray((parsed as { keys?: unknown }).keys)
			? ((parsed as { keys: unknown[] }).keys)
			: [parsed];
	if (list.length === 0) throw new Error('OAUTH_PRIVATE_JWK has no keys.');

	const jwks = list.map(checkJwk);
	const kids = new Set(jwks.map((jwk) => jwk.kid));
	if (kids.size !== jwks.length) throw new Error('OAUTH_PRIVATE_JWK has two keys with the same kid.');

	const keys = await Promise.all(jwks.map((jwk) => JoseKey.fromJWK(jwk)));
	return {
		keys,
		jwks: {
			keys: jwks.map(({ x, y, kid }) => ({ kty: 'EC', crv: 'P-256', x, y, kid, alg: 'ES256', use: 'sig' }))
		}
	};
}
