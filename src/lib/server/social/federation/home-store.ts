/**
 * The home's record of members of other deployments, in Postgres (`migrations/0230`): the
 * `FederationHomeStore` the social API asks (`packages/api/src/federation/home/store.ts`), and the
 * rows `/admin/federation` lists.
 */

import type { BlockedHost, FederationHomeStore, FederationPerson } from '@dogpark/api';
import type { Db } from '#lib/server/db/client.ts';

interface PersonRow {
	did: string;
	handle: string;
	displayName: string;
	app: string;
	pdsHost: string;
	termsVersion: string | null;
	firstSeen: Date;
	lastSeen: Date;
	blockedAt: Date | null;
}

const person = (row: PersonRow): FederationPerson => ({
	did: row.did,
	handle: row.handle,
	displayName: row.displayName,
	app: row.app,
	pdsHost: row.pdsHost,
	termsVersion: row.termsVersion,
	firstSeen: row.firstSeen.getTime(),
	lastSeen: row.lastSeen.getTime(),
	blockedAt: row.blockedAt ? row.blockedAt.getTime() : null
});

/** `by` is the site admin's account ID; anything that is not one is kept as nobody. */
const adminId = (by: string | null): string | null =>
	by && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(by) ? by : null;

export function createHomeStore(db: Db): FederationHomeStore {
	return {
		async localAccount(did) {
			const [row] = await db<{ isSuspended: boolean }[]>`SELECT is_suspended FROM accounts WHERE did = ${did}`;
			return row ? { suspended: row.isSuspended } : null;
		},
		async person(did) {
			const [row] = await db<PersonRow[]>`SELECT * FROM federation_people WHERE did = ${did}`;
			return row ? person(row) : null;
		},
		async seen(p, at) {
			const when = new Date(at);
			await db`
				INSERT INTO federation_people (did, handle, display_name, app, pds_host, terms_version, first_seen, last_seen)
				VALUES (${p.did}, ${p.handle}, ${p.displayName}, ${p.app}, ${p.pdsHost}, ${p.termsVersion}, ${when}, ${when})
				ON CONFLICT (did) DO UPDATE SET
					handle = excluded.handle,
					display_name = excluded.display_name,
					app = excluded.app,
					pds_host = excluded.pds_host,
					terms_version = excluded.terms_version,
					last_seen = excluded.last_seen
			`;
		},
		async recent(limit) {
			const rows = await db<PersonRow[]>`SELECT * FROM federation_people ORDER BY last_seen DESC LIMIT ${limit}`;
			return rows.map(person);
		},
		async idle(before, limit) {
			const rows = await db<{ did: string }[]>`
				SELECT p.did FROM federation_people p
				WHERE p.last_seen < ${new Date(before)} AND p.blocked_at IS NULL
					AND EXISTS (SELECT 1 FROM social_users u WHERE u.did = p.did)
					AND NOT EXISTS (SELECT 1 FROM social_memberships m WHERE m.member_did = p.did)
					AND NOT EXISTS (SELECT 1 FROM social_posts o WHERE o.author_did = p.did)
				ORDER BY p.last_seen
				LIMIT ${limit}
			`;
			return rows.map((row) => row.did);
		},
		async block(did, by, at) {
			const when = new Date(at);
			// A person can be blocked by their DID before they ever come.
			await db`
				INSERT INTO federation_people (did, first_seen, last_seen, blocked_at, blocked_by)
				VALUES (${did}, ${when}, ${when}, ${when}, ${adminId(by)})
				ON CONFLICT (did) DO UPDATE SET blocked_at = excluded.blocked_at, blocked_by = excluded.blocked_by
			`;
		},
		async unblock(did) {
			await db`UPDATE federation_people SET blocked_at = NULL, blocked_by = NULL WHERE did = ${did}`;
		},
		async blockedHosts() {
			const rows = await db<{ host: string; blockedAt: Date }[]>`SELECT host, blocked_at FROM federation_blocked_hosts ORDER BY blocked_at DESC`;
			return rows.map((row): BlockedHost => ({ host: row.host, blockedAt: row.blockedAt.getTime() }));
		},
		async blockHost(host, by, at) {
			await db`
				INSERT INTO federation_blocked_hosts (host, blocked_at, blocked_by) VALUES (${host}, ${new Date(at)}, ${adminId(by)})
				ON CONFLICT (host) DO NOTHING
			`;
		},
		async unblockHost(host) {
			await db`DELETE FROM federation_blocked_hosts WHERE host = ${host}`;
		}
	};
}
