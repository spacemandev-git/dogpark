/**
 * For tests: holds a `PgServiceIndex`'s in-memory copy to the database. `expectCopyMatches` loads
 * a second index from the same database and compares the two, table by table and through every
 * synchronous read (so a secondary index that drifted from its table shows too).
 */

import { expect } from 'bun:test';
import type postgres from 'postgres';
import type { NotifyScope } from '@dogpark/shared';
import type { Logger } from '@dogpark/api';
import { noopSink } from '../db/index.ts';
import { CACHED_TABLES, SHAPES, Table } from './copy.ts';
import { createPgServiceIndex, heldCopy, type PgServiceIndex } from './index.ts';

/** A logger that keeps what it is told, for tests that look at it. */
export function keptLog(): Logger & { lines: { level: string; message: string; fields?: Record<string, unknown> }[] } {
	const lines: { level: string; message: string; fields?: Record<string, unknown> }[] = [];
	const at = (level: string) => (message: string, fields?: Record<string, unknown>) => void lines.push({ level, message, fields });
	return { lines, info: at('info'), warn: at('warn'), error: at('error') };
}

const sorted = (table: Table<object>, key: readonly string[]) =>
	[...table.values()].map((r) => ({ ...r })).sort((a, b) => (Table.keyOf(key, a) < Table.keyOf(key, b) ? -1 : 1));

/**
 * Fails unless `index`'s copy holds exactly what the database holds: every table equal row for row,
 * every secondary index in agreement with its table, and every synchronous read answering the same
 * as an index freshly loaded from the database, for every key either of them knows.
 */
export async function expectCopyMatches(index: PgServiceIndex, db: postgres.Sql): Promise<void> {
	const fresh = await createPgServiceIndex({ db, changes: noopSink, now: () => 0, log: keptLog(), pingMs: 60_000 });
	try {
		const mine = heldCopy(index);
		const theirs = heldCopy(fresh);
		for (const name of CACHED_TABLES) {
			const key = SHAPES[name].key;
			expect({ table: name, indexesAgree: (mine[name] as Table<object>).indexesAgree() }).toEqual({ table: name, indexesAgree: true });
			expect({ table: name, rows: sorted(mine[name] as Table<object>, key) }).toEqual({ table: name, rows: sorted(theirs[name] as Table<object>, key) });
		}

		// Every key either copy knows, read through both indexes.
		const all = <T>(pick: (i: PgServiceIndex) => Iterable<T>) => [...pick(index), ...pick(fresh)];
		const both = <T>(read: (i: PgServiceIndex) => T, what: string) => expect({ what, value: read(index) }).toEqual({ what, value: read(fresh) });
		const rows = (i: PgServiceIndex) => heldCopy(i);

		both((i) => [...i.allUsers()].sort((a, b) => (a.did < b.did ? -1 : 1)), 'allUsers');
		both((i) => [...i.allGroups()].sort((a, b) => (a.did < b.did ? -1 : 1)), 'allGroups');
		const dids = new Set<string>();
		const groups = new Set<string>();
		for (const u of all((i) => rows(i).user.values())) {
			dids.add(u.did);
			both((i) => i.getUserByHandle(u.handle), `getUserByHandle ${u.handle}`);
		}
		for (const p of all((i) => rows(i).user_private.values())) dids.add(p.did);
		for (const d of all((i) => rows(i).push_device.values())) dids.add(d.did);
		for (const m of all((i) => rows(i).membership.values())) {
			dids.add(m.memberDid);
			groups.add(m.groupDid);
		}
		for (const g of all((i) => rows(i).group.values())) groups.add(g.did);
		for (const r of all((i) => rows(i).role.values())) groups.add(r.groupDid);
		for (const did of dids) {
			both((i) => i.getUser(did), `getUser ${did}`);
			both((i) => i.getUserPrivate(did), `getUserPrivate ${did}`);
			both((i) => i.listPushDevices(did), `listPushDevices ${did}`);
			both((i) => i.listMembershipsOf(did), `listMembershipsOf ${did}`);
		}
		for (const g of groups) {
			both((i) => i.getGroup(g), `getGroup ${g}`);
			both((i) => i.listRoles(g), `listRoles ${g}`);
			both((i) => i.listMembers(g), `listMembers ${g}`);
			both((i) => i.listJoinRequests(g), `listJoinRequests ${g}`);
			both((i) => i.listChannels(g), `listChannels ${g}`);
			both((i) => i.listEvents(g), `listEvents ${g}`);
		}
		for (const r of all((i) => rows(i).role.values())) both((i) => i.getRole(r.groupDid, r.roleId), `getRole ${r.id}`);
		for (const m of all((i) => rows(i).membership.values())) both((i) => i.getMembership(m.groupDid, m.memberDid), `getMembership ${m.id}`);
		for (const v of all((i) => rows(i).group_invite.values())) both((i) => i.getInvite(v.groupDid, v.memberDid), `getInvite ${v.id}`);
		for (const j of all((i) => rows(i).join_request.values())) {
			both((i) => i.getJoinRequest(j.groupDid, j.memberDid), `getJoinRequest ${j.id}`);
			both((i) => i.listJoinRequests(j.groupDid), `listJoinRequests ${j.groupDid}`);
		}
		for (const c of all((i) => rows(i).channel.values())) {
			both((i) => i.getChannel(c.id), `getChannel ${c.id}`);
			both((i) => i.listChannels(c.groupDid), `listChannels ${c.groupDid}`);
		}
		for (const e of all((i) => rows(i).event.values())) {
			both((i) => i.getEvent(e.uri), `getEvent ${e.uri}`);
			both((i) => i.getEventByShareToken(e.shareToken), `getEventByShareToken ${e.shareToken}`);
			both((i) => i.listEvents(e.groupDid), `listEvents ${e.groupDid}`);
			both((i) => i.listRsvps(e.uri), `listRsvps ${e.uri}`);
		}
		for (const r of all((i) => rows(i).rsvp.values())) {
			both((i) => i.getRsvp(r.eventUri, r.attendeeDid), `getRsvp ${r.id}`);
			both((i) => i.listRsvps(r.eventUri), `listRsvps ${r.eventUri}`);
		}
		for (const tk of all((i) => rows(i).ticket.values())) both((i) => i.getTicket(tk.eventUri, tk.attendeeDid), `getTicket ${tk.id}`);
		for (const m of all((i) => rows(i).media.values())) {
			both((i) => i.getMedia(m.id), `getMedia ${m.id}`);
			both((i) => i.listMediaIn(m.scopeKind, m.scopeId), `listMediaIn ${m.scopeKind} ${m.scopeId}`);
			both((i) => i.listMediaOf(m.ownerDid), `listMediaOf ${m.ownerDid}`);
		}
		for (const m of all((i) => rows(i).chat_member.values())) {
			both((i) => i.getChatMember(m.chatId, m.memberDid), `getChatMember ${m.id}`);
			both((i) => i.listChatMembers(m.chatId), `listChatMembers ${m.chatId}`);
		}
		for (const s of all((i) => rows(i).notify_setting.values())) {
			both((i) => i.getNotifySetting(s.did, s.scope as NotifyScope, s.target), `getNotifySetting ${s.id}`);
		}
	} finally {
		await fresh.close();
	}
}
