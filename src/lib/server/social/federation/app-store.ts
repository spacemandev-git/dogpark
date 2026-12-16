/**
 * The app's side of groups across deployments, in Postgres (migration 0231): the groups of other
 * deployments each person added, and which terms of each deployment they agreed to. The contract
 * and its in-memory twin are `FederationStore` in `@dogpark/api`. Rows go with the account
 * (foreign keys on `accounts.did`).
 */

import type { AddedGroupRow, FederationStore } from '@dogpark/api';
import type { Db } from '#lib/server/db/client.ts';

/** Columns come back in camelCase (`db/client.ts`). */
type Row = Omit<AddedGroupRow, 'addedAt'> & { addedAt: Date };

const toRow = (r: Row): AddedGroupRow => ({ ...r, addedAt: r.addedAt.getTime() });

export function createPgFederationStore(db: Db): FederationStore {
	return {
		async groupsOf(memberDid, scope) {
			const rows = await db<Row[]>`
				SELECT * FROM federation_groups WHERE member_did = ${memberDid} AND scope = ${scope}
				ORDER BY added_at DESC, group_did
			`;
			return rows.map(toRow);
		},
		async homesOf(memberDid) {
			const rows = await db<{ home: string }[]>`SELECT DISTINCT home FROM federation_groups WHERE member_did = ${memberDid}`;
			return rows.map((r) => r.home);
		},
		async putGroup(row) {
			await db`
				INSERT INTO federation_groups (member_did, scope, home, group_did, handle, name, avatar, community_host, community_name, added_at)
				VALUES (${row.memberDid}, ${row.scope}, ${row.home}, ${row.groupDid}, ${row.handle}, ${row.name}, ${row.avatar},
					${row.communityHost}, ${row.communityName}, ${new Date(row.addedAt)})
				ON CONFLICT (member_did, scope, group_did) DO UPDATE SET
					home = EXCLUDED.home, handle = EXCLUDED.handle, name = EXCLUDED.name, avatar = EXCLUDED.avatar,
					community_host = EXCLUDED.community_host, community_name = EXCLUDED.community_name
			`;
		},
		async refreshGroup(home, groupDid, fields) {
			await db`
				UPDATE federation_groups SET handle = ${fields.handle}, name = ${fields.name}, avatar = ${fields.avatar}
				WHERE home = ${home} AND group_did = ${groupDid}
					AND (handle, name, avatar) IS DISTINCT FROM (${fields.handle}, ${fields.name}, ${fields.avatar})
			`;
		},
		async removeGroup(memberDid, scope, groupDid) {
			const rows = await db`DELETE FROM federation_groups WHERE member_did = ${memberDid} AND scope = ${scope} AND group_did = ${groupDid} RETURNING 1`;
			return rows.length > 0;
		},
		async termsOf(memberDid, home) {
			const [row] = await db<{ version: string }[]>`SELECT version FROM federation_terms WHERE member_did = ${memberDid} AND home = ${home}`;
			return row?.version ?? null;
		},
		async acceptTerms(memberDid, home, version, at) {
			await db`
				INSERT INTO federation_terms (member_did, home, version, accepted_at) VALUES (${memberDid}, ${home}, ${version}, ${new Date(at)})
				ON CONFLICT (member_did, home) DO UPDATE SET version = EXCLUDED.version, accepted_at = EXCLUDED.accepted_at
			`;
		}
	};
}
