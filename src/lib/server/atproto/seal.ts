/**
 * Encryption at rest for what the OAuth client stores: access and refresh tokens and the DPoP
 * private keys they are bound to. A copy of the database alone must not let anyone act as anyone
 * on their PDS.
 *
 * One AES-256-GCM key per purpose, derived from APP_SECRET with HKDF-SHA256. The row's own key
 * (the state id, the DID) is bound in as associated data, so a sealed value moved to another row
 * does not open. Changing APP_SECRET makes every stored value unreadable, which signs everyone out
 * of their PDS sessions; the app's own sessions are unaffected but `/auth/recheck` will ask them
 * to sign in again.
 */

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const SALT = 'dogpark-webapp/seal/v1';

export interface Sealer {
	seal(purpose: string, rowKey: string, plaintext: string): string;
	/** The plaintext, or null when the value was sealed with another secret, purpose or row. */
	open(purpose: string, rowKey: string, sealed: string): string | null;
}

export function createSealer(secret: string): Sealer {
	if (typeof secret !== 'string' || secret.length < 32) {
		throw new Error('APP_SECRET must be at least 32 characters of random data.');
	}
	const keys = new Map<string, Buffer>();
	const keyFor = (purpose: string) => {
		let key = keys.get(purpose);
		if (!key) {
			key = Buffer.from(hkdfSync('sha256', secret, SALT, `purpose:${purpose}`, 32));
			keys.set(purpose, key);
		}
		return key;
	};

	return {
		seal(purpose, rowKey, plaintext) {
			const iv = randomBytes(12);
			const cipher = createCipheriv('aes-256-gcm', keyFor(purpose), iv);
			cipher.setAAD(Buffer.from(`${purpose}\n${rowKey}`));
			const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
			return `${VERSION}.${Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url')}`;
		},
		open(purpose, rowKey, sealed) {
			if (typeof sealed !== 'string' || !sealed.startsWith(`${VERSION}.`)) return null;
			const raw = Buffer.from(sealed.slice(VERSION.length + 1), 'base64url');
			if (raw.length < 12 + 16) return null;
			try {
				const decipher = createDecipheriv('aes-256-gcm', keyFor(purpose), raw.subarray(0, 12));
				decipher.setAAD(Buffer.from(`${purpose}\n${rowKey}`));
				decipher.setAuthTag(raw.subarray(raw.length - 16));
				return Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]).toString('utf8');
			} catch {
				return null;
			}
		}
	};
}
