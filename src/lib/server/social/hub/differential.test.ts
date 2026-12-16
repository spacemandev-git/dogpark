/**
 * The 28 views held to a model of them written out here over plain arrays (ported from the earlier
 * implementation's views), and `affects` held to what really changed: random sequences of index writes and hub calls, and
 * after each step every view for every person is run and compared with the model, and any
 * subscription whose answer changed must have been re-run by one of the step's changes (or a
 * client would have kept the old answer). Counters and the index's copy are checked too.
 *
 * Seeded, so a failure reproduces: `SOCIAL_DIFF_SEED=<n> SOCIAL_DIFF_STEPS=<n> bun test …` runs
 * one longer sequence instead of the default short ones.
 */

import { afterAll, beforeAll, expect, test } from 'bun:test';
import type postgres from 'postgres';
import type { ViewName } from '@dogpark/index';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { SOCIAL_TABLES, select, recordingSink, type Change } from '../db/index.ts';
import { createPgServiceIndex, type PgServiceIndex } from '../index/index.ts';
import { expectCopyMatches, keptLog } from '../index/testing.ts';
import { affects, runView } from './views.ts';
import { viewArgs } from './args.ts';
import { runCall, Refused } from './calls.ts';

let t: TestDb;
let index: PgServiceIndex;
const sink = recordingSink();

const P = ['did:plc:p1', 'did:plc:p2', 'did:plc:p3', 'did:plc:p4'];
const G = ['did:plc:g1', 'did:plc:g2', 'did:plc:g3'];
const ROLES = ['mod', 'mgr', 'bot', 'r1'];
const POWERS = ['moderate', 'manageMembers', 'manageEvents'];
const POSTS = Array.from({ length: 6 }, (_, i) => `at://post/${i}`);
const COMMENTS = Array.from({ length: 6 }, (_, i) => `at://comment/${i}`);
const CHANNELS = ['ch-1', 'ch-2', 'ch-3'];
const EVENTS = Array.from({ length: 3 }, (_, i) => `at://event/${i}`);
const CHATS = ['chat-aaaaaaaa', 'chat-bbbbbbbb', 'chat-cccccccc'];

// A seeded PRNG so a failure reproduces.
let seed = 0;
const rnd = () => {
	seed = (seed * 1103515245 + 12345) & 0x7fffffff;
	return seed / 0x7fffffff;
};
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const coin = (p = 0.5) => rnd() < p;
const subset = <T>(xs: readonly T[], p = 0.4): T[] => xs.filter(() => coin(p));

// ---- The module's view logic, over plain arrays ---------------------------------------------------

// Rows of every table go through the same generic code, so a field's type is whatever its table says.
type Row = Record<string, any>;
type State = Record<string, Row[]>;

function stringArray(json: string): string[] {
	if (!json) return [];
	try {
		const v: unknown = JSON.parse(json);
		return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
	} catch {
		return [];
	}
}

async function loadState(db: postgres.Sql): Promise<State> {
	const s: State = {};
	for (const name of Object.keys(SOCIAL_TABLES) as (keyof typeof SOCIAL_TABLES)[]) {
		const info = SOCIAL_TABLES[name];
		const raw = await db`SELECT ${select(db, name)} FROM ${db(info.table)}`;
		s[name] = raw.map((r) => info.toRow(r) as Row);
	}
	return s;
}

function model(s: State) {
	const membershipOf = (g: string, me: string) => s.membership!.find((m) => m.groupDid === g && m.memberDid === me);
	const group = (g: string) => s.group!.find((x) => x.did === g);
	const canReadGroup = (g: string, me: string) => !!membershipOf(g, me) || group(g)?.visibility === 'public';
	const rolesOf = (g: string, me: string) => {
		const m = membershipOf(g, me);
		return m ? stringArray(m.roles) : [];
	};
	const hasPower = (g: string, me: string, power: string) =>
		rolesOf(g, me).some((rid) => {
			const r = s.role!.find((x) => x.groupDid === g && x.roleId === rid);
			return !!r && stringArray(r.powers).includes(power);
		});
	const canReadChannel = (ch: Row, me: string) => {
		const m = membershipOf(ch.groupDid, me);
		if (!m) return false;
		const allowed = stringArray(ch.readRoles);
		if (allowed.length === 0) return true;
		const mine = stringArray(m.roles);
		return allowed.some((r) => mine.includes(r));
	};
	const visibility = (g: string, me: string) => (row: Row) => !row.hidden || row.authorDid === me || hasPower(g, me, 'moderate');
	const want = (limit: number) => Math.min(Math.max(0, Math.floor(limit)), 500);
	const newest = (rows: Row[], newestSeq: number, limit: number, floor: number, keep: (r: Row) => boolean) =>
		rows
			.filter((r) => r.seq <= newestSeq && r.seq > floor)
			.sort((a, b) => b.seq - a.seq)
			.filter(keep)
			.slice(0, want(limit));
	const newestPosts = (g: string, me: string, limit: number) => {
		const gr = group(g);
		if (!gr) return [];
		return newest(
			s.post!.filter((p) => p.groupDid === g),
			gr.postSeq,
			limit,
			0,
			visibility(g, me)
		);
	};
	const readablePost = (uri: string, me: string) => {
		const p = s.post!.find((x) => x.uri === uri);
		if (!p || !canReadGroup(p.groupDid, me)) return undefined;
		return visibility(p.groupDid, me)(p) ? p : undefined;
	};
	const mine = (table: string, col: string, me: string) => s[table]!.filter((r) => r[col] === me);
	// Each view takes its own positional arguments, as the contract lists them.
	const views: Record<string, (me: string, args: any[]) => Row[]> = {
		my_profile: (me) => mine('user_private', 'did', me),
		my_memberships: (me) => mine('membership', 'memberDid', me),
		my_groups: (me) => mine('membership', 'memberDid', me).flatMap((m) => (group(m.groupDid) ? [group(m.groupDid)!] : [])),
		my_invites: (me) => mine('group_invite', 'memberDid', me),
		my_join_requests: (me) => mine('join_request', 'memberDid', me),
		group_by_did: (me, [g]) => {
			const gr = group(g);
			if (!gr) return [];
			const ok =
				gr.listed ||
				canReadGroup(g, me) ||
				s.group_invite!.some((i) => i.groupDid === g && i.memberDid === me) ||
				s.join_request!.some((j) => j.groupDid === g && j.memberDid === me);
			return ok ? [gr] : [];
		},
		group_roles: (me, [g]) => (canReadGroup(g, me) ? s.role!.filter((r) => r.groupDid === g) : []),
		// The head of the member list (rank, then name, then DID; bots never listed) and my own row.
		group_members: (me, [g, limit]) => {
			if (!canReadGroup(g, me)) return [];
			const rank = (m: Row) => {
				const held = stringArray(m.roles).flatMap((id) => s.role!.filter((r) => r.groupDid === g && r.roleId === id));
				if (held.some((r) => r.isBot)) return 9;
				if (held.some((r) => r.roleId === 'admin' || stringArray(r.powers).includes('manageGroup'))) return 0;
				if (held.some((r) => stringArray(r.powers).length > 0)) return 1;
				return held.some((r) => !r.isDefault) ? 2 : 3;
			};
			const name = (did: string) => {
				const u = s.user!.find((x) => x.did === did);
				return u ? (u.displayName || u.handle).toLowerCase() : '';
			};
			const key = (m: Row): [number, string, string] => [rank(m), name(m.memberDid), m.memberDid];
			const head = s.membership!
				.filter((m) => m.groupDid === g && rank(m) < 9)
				.sort((a, b) => {
					const x = key(a);
					const y = key(b);
					for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
					return 0;
				})
				.slice(0, want(limit));
			const mine = membershipOf(g, me);
			return mine && !head.includes(mine) ? [...head, mine] : head;
		},
		group_join_requests: (me, [g]) => (hasPower(g, me, 'manageMembers') ? s.join_request!.filter((r) => r.groupDid === g) : []),
		group_invites: (me, [g]) => (hasPower(g, me, 'manageMembers') ? s.group_invite!.filter((r) => r.groupDid === g) : []),
		home_posts: (me, [per]) => mine('membership', 'memberDid', me).flatMap((m) => newestPosts(m.groupDid, me, per)),
		group_posts: (me, [g, limit]) => (canReadGroup(g, me) ? newestPosts(g, me, limit) : []),
		post_by_uri: (me, [uri]) => {
			const p = readablePost(uri, me);
			return p ? [p] : [];
		},
		post_comments: (me, [uri]) => {
			const p = readablePost(uri, me);
			if (!p) return [];
			return s.comment!.filter((c) => c.postUri === uri).filter(visibility(p.groupDid, me));
		},
		my_poll_votes: (me) =>
			mine('poll_vote', 'voterDid', me)
				.filter((v) => canReadGroup(v.groupDid, me))
				.sort((a, b) => b.votedAt - a.votedAt)
				.slice(0, 500),
		my_channels: (me) =>
			mine('membership', 'memberDid', me).flatMap((m) => s.channel!.filter((c) => c.groupDid === m.groupDid && canReadChannel(c, me))),
		channel_messages: (me, [id, limit]) => {
			const ch = s.channel!.find((c) => c.id === id);
			if (!ch || !canReadChannel(ch, me)) return [];
			return newest(
				s.channel_message!.filter((m) => m.channelId === id),
				ch.messageSeq,
				limit,
				0,
				visibility(ch.groupDid, me)
			);
		},
		my_channel_reads: (me) => mine('channel_read', 'memberDid', me),
		my_events: (me) => {
			const out: Row[] = [];
			const seen = new Set<string>();
			for (const m of mine('membership', 'memberDid', me)) {
				for (const ev of s.event!.filter((e) => e.groupDid === m.groupDid)) {
					seen.add(ev.uri);
					out.push(ev);
				}
			}
			for (const r of mine('rsvp', 'attendeeDid', me)) {
				if (seen.has(r.eventUri)) continue;
				const ev = s.event!.find((e) => e.uri === r.eventUri);
				if (!ev) continue;
				seen.add(ev.uri);
				out.push(membershipOf(ev.groupDid, me) ? ev : { ...ev, shareToken: '' });
			}
			return out;
		},
		event_rsvps: (me, [uri]) => {
			const ev = s.event!.find((e) => e.uri === uri);
			if (!ev) return [];
			const isMember = !!membershipOf(ev.groupDid, me);
			// A host counts only while a member; a guest sees the list only while coming.
			const isAdmin = isMember && (stringArray(ev.hosts).includes(me) || hasPower(ev.groupDid, me, 'manageEvents'));
			const all = s.rsvp!.filter((r) => r.eventUri === uri);
			if (isAdmin) return all;
			const own = all.filter((r) => r.attendeeDid === me);
			const coming = own.some((r) => r.status === 'going' || (r.status === 'interested' && !ev.requiresApproval));
			const mayList = ev.showAttendees && (isMember || coming);
			if (!mayList) return own;
			// Who checked in, and when, is the admins' alone.
			return all
				.filter((r) => r.attendeeDid === me || r.status === 'going' || r.status === 'interested')
				.map((r) => (r.attendeeDid === me ? r : { ...r, checkedInAt: 0, checkedInBy: '' }));
		},
		my_rsvps: (me) => mine('rsvp', 'attendeeDid', me),
		my_tickets: (me) => mine('ticket', 'attendeeDid', me),
		my_notifications: (me, [limit]) =>
			mine('notification', 'recipientDid', me)
				.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
				.slice(0, Math.min(limit, 500)),
		my_notify_settings: (me) => mine('notify_setting', 'did', me),
		my_chats: (me) => mine('chat_member', 'memberDid', me).flatMap((m) => s.chat!.filter((c) => c.id === m.chatId)),
		// Someone else's read position and mute are theirs alone.
		my_chat_members: (me) =>
			mine('chat_member', 'memberDid', me).flatMap((m) =>
				s.chat_member!.filter((x) => x.chatId === m.chatId).map((x) => (x.memberDid === me ? x : { ...x, lastReadSeq: 0, muted: false }))
			),
		my_chat_keys: (me) => mine('chat_key', 'recipientDid', me),
		chat_messages: (me, [id, limit]) => {
			const m = s.chat_member!.find((x) => x.chatId === id && x.memberDid === me);
			const c = s.chat!.find((x) => x.id === id);
			if (!m || !c) return [];
			return newest(
				s.chat_message!.filter((x) => x.chatId === id),
				c.messageSeq,
				limit,
				m.joinedSeq,
				() => true
			);
		}
	};
	return views;
}

// ---- Subscriptions under test ---------------------------------------------------------------------

const SUBS: [ViewName, unknown[]][] = [
	['my_profile', []],
	['my_memberships', []],
	['my_groups', []],
	['my_invites', []],
	['my_join_requests', []],
	...G.flatMap((g) => [
		['group_by_did', [g]],
		['group_roles', [g]],
		['group_members', [g, 1]],
		['group_members', [g, 50]],
		['group_join_requests', [g]],
		['group_invites', [g]],
		['group_posts', [g, 2]],
		['group_posts', [g, 50]]
	] as [ViewName, unknown[]][]),
	['home_posts', [1]],
	['home_posts', [50]],
	...POSTS.flatMap((u) => [
		['post_by_uri', [u]],
		['post_comments', [u]]
	] as [ViewName, unknown[]][]),
	['my_poll_votes', []],
	['my_channels', []],
	...CHANNELS.flatMap((c) => [
		['channel_messages', [c, 2]],
		['channel_messages', [c, 50]]
	] as [ViewName, unknown[]][]),
	['my_channel_reads', []],
	['my_events', []],
	...EVENTS.map((e) => ['event_rsvps', [e]] as [ViewName, unknown[]]),
	['my_rsvps', []],
	['my_tickets', []],
	['my_notifications', [50]],
	['my_notify_settings', []],
	['my_chats', []],
	['my_chat_members', []],
	['my_chat_keys', []],
	...CHATS.flatMap((c) => [
		['chat_messages', [c, 2]],
		['chat_messages', [c, 50]]
	] as [ViewName, unknown[]][])
];

const canon = (rows: unknown[]) =>
	rows
		.map((r) => JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v)))
		.sort()
		.join('\n');

// ---- Random operations ----------------------------------------------------------------------------

let clock = 1_000;
const now = () => clock;

async function chatState(chatId: string) {
	const [c] = await t.sql`SELECT key_epoch, keyed_epoch, kind FROM social_chats WHERE id = ${chatId}`;
	const members = (await t.sql`SELECT member_did FROM social_chat_members WHERE chat_id = ${chatId}`).map((r) => r.memberDid as string);
	return c ? { keyEpoch: c.keyEpoch as number, keyedEpoch: c.keyedEpoch as number, members } : null;
}
const keysFor = (dids: string[]) => dids.map((did) => ({ did, wrappedKey: `k-${did}-${clock}` }));

async function call(me: string, reducer: string, args: unknown): Promise<readonly Change[]> {
	try {
		const out = await runCall(t.sql, { me, now: now() }, reducer as never, args as never);
		await index.refresh(out.changes);
		return out.changes;
	} catch (error) {
		if (error instanceof Refused) return [];
		throw error;
	}
}

async function idx(fn: () => Promise<void>): Promise<readonly Change[]> {
	sink.clear();
	try {
		await fn();
	} catch (error) {
		const m = (error as Error).message;
		if (!/Unknown|cannot move|no poll|closed|no such option|hidden|share token|no ticket|Nothing with that URI|ticket code/.test(m)) throw error;
	}
	return sink.all();
}

const groupRow = (did: string) => ({
	did,
	handle: did.split(':').pop()!,
	name: did,
	description: '',
	avatarUrl: '',
	bannerUrl: '',
	visibility: coin() ? 'public' : 'private',
	joinPolicy: 'open',
	listed: coin(),
	createdAt: 1,
	updatedAt: clock,
	area: '',
	createGroups: ''
});

const OPS: { name: string; weight: number; run: () => Promise<readonly Change[]> }[] = [
	{ name: 'putGroup', weight: 2, run: () => idx(() => index.putGroup(groupRow(pick(G)))) },
	{ name: 'deleteGroup', weight: 0.3, run: () => idx(() => index.deleteGroup(pick(G))) },
	{
		name: 'putRole',
		weight: 2,
		run: () =>
			idx(() =>
				index.putRole({
					groupDid: pick(G),
					roleId: pick(ROLES),
					name: 'r',
					description: '',
					color: '',
					emoji: '',
					powers: JSON.stringify(subset(POWERS)),
					permissions: '[]',
					canAssign: '[]',
					isDefault: false,
					isBot: coin(0.2),
					position: 0
				} as never)
			)
	},
	{ name: 'deleteRole', weight: 0.5, run: () => idx(() => index.deleteRole(pick(G), pick(ROLES))) },
	{
		name: 'putMembership',
		weight: 4,
		run: () => idx(() => index.putMembership({ groupDid: pick(G), memberDid: pick(P), roles: JSON.stringify(subset(ROLES)), joinedAt: clock, confirmed: true } as never))
	},
	{ name: 'deleteMembership', weight: 2, run: () => idx(() => index.deleteMembership(pick(G), pick(P))) },
	{
		name: 'putInvite',
		weight: 1,
		run: () => idx(() => index.putInvite({ groupDid: pick(G), memberDid: pick(P), invitedBy: pick(P), message: '', createdAt: clock, expiresAt: 0 } as never))
	},
	{ name: 'deleteInvite', weight: 0.5, run: () => idx(() => index.deleteInvite(pick(G), pick(P))) },
	{ name: 'putJoinRequest', weight: 1, run: () => idx(() => index.putJoinRequest({ groupDid: pick(G), memberDid: pick(P), message: '', createdAt: clock } as never)) },
	{ name: 'deleteJoinRequest', weight: 0.5, run: () => idx(() => index.deleteJoinRequest(pick(G), pick(P))) },
	{
		name: 'putPost',
		weight: 3,
		run: async () => {
			const uri = pick(POSTS);
			const [held] = await t.sql`SELECT group_did FROM social_posts WHERE uri = ${uri}`;
			const groupDid = (held?.groupDid as string) ?? pick(G);
			const poll = coin(0.5) ? JSON.stringify({ options: ['a', 'b'], endsAt: 1e15 }) : '';
			return idx(() =>
				index.putPost({ uri, groupDid, authorDid: pick(P), text: 't', facets: '', media: '', embed: '', createdAt: clock, editedAt: 0, hidden: coin(0.3), poll } as never)
			);
		}
	},
	{ name: 'setHidden', weight: 2, run: () => idx(() => index.setHidden(pick([...POSTS, ...COMMENTS]), coin())) },
	{ name: 'deletePost', weight: 0.5, run: () => idx(() => index.deletePost(pick(POSTS))) },
	{ name: 'setPollVote', weight: 1.5, run: () => idx(() => index.setPollVote(pick(POSTS), pick(P), coin(0.2) ? null : pick([0, 1]), clock)) },
	{
		name: 'putComment',
		weight: 2,
		run: () =>
			idx(() =>
				index.putComment({
					uri: pick(COMMENTS),
					postUri: pick(POSTS),
					parentUri: '',
					groupDid: pick(G),
					authorDid: pick(P),
					text: 'c',
					facets: '',
					media: '',
					embed: '',
					depth: 0,
					createdAt: clock,
					editedAt: 0,
					hidden: coin(0.3)
				})
			)
	},
	{ name: 'deleteComment', weight: 0.5, run: () => idx(() => index.deleteComment(pick(COMMENTS))) },
	{
		name: 'putChannel',
		weight: 2,
		run: () =>
			idx(() =>
				index.putChannel({ id: pick(CHANNELS), groupDid: pick(G), name: 'c', description: '', readRoles: JSON.stringify(subset(ROLES, 0.3)), createdAt: 1 } as never)
			)
	},
	{ name: 'deleteChannel', weight: 0.3, run: () => idx(() => index.deleteChannel(pick(CHANNELS))) },
	{
		name: 'putChannelMessage',
		weight: 3,
		run: () =>
			idx(() =>
				index.putChannelMessage({
					uri: `at://msg/${Math.floor(rnd() * 8)}`,
					channelId: pick(CHANNELS),
					groupDid: pick(G),
					authorDid: pick(P),
					text: 'm',
					facets: '',
					media: '',
					embed: '',
					replyTo: '',
					createdAt: clock,
					editedAt: 0,
					hidden: coin(0.3)
				} as never)
			)
	},
	{
		name: 'putEvent',
		weight: 2,
		run: () =>
			idx(() =>
				index.putEvent({
					uri: pick(EVENTS),
					groupDid: pick(G),
					name: 'e',
					description: '',
					bannerUrl: '',
					startsAt: 1,
					endsAt: 2,
					timezone: '',
					location: '',
					showAttendees: coin(),
					shareable: true,
					requiresApproval: false,
					capacity: 0,
					hosts: JSON.stringify(subset(P, 0.25)),
					shareToken: '',
					createdBy: pick(P),
					createdAt: 1,
					updatedAt: clock,
					cancelled: false
				} as never)
			)
	},
	{ name: 'deleteEvent', weight: 0.3, run: () => idx(() => index.deleteEvent(pick(EVENTS))) },
	{
		name: 'setRsvp',
		weight: 3,
		run: () =>
			idx(() =>
				index.setRsvp({ eventUri: pick(EVENTS), attendeeDid: pick(P), status: pick(['going', 'interested', 'declined', 'requested']), isGuest: coin(0.3), updatedAt: clock, ticketCode: `t${clock}` })
			)
	},
	{ name: 'deleteRsvp', weight: 0.5, run: () => idx(() => index.deleteRsvp(pick(EVENTS), pick(P))) },
	{
		name: 'notify',
		weight: 1,
		run: () => idx(() => index.notify([{ recipientDid: pick(P), kind: 'invite', actorDid: 'did:plc:someone', groupDid: pick(G), subjectUri: '', preview: '', createdAt: clock }]))
	},
	{ name: 'setNotifySetting', weight: 0.5, run: () => idx(() => index.setNotifySetting(pick(P), 'group', pick(G), coin() ? '{"posts":"off"}' : '', clock)) },
	// Hub calls.
	{
		name: 'create_chat',
		weight: 1,
		run: () => {
			const me = pick(P);
			const others = subset(P.filter((p) => p !== me), 0.5);
			if (others.length === 0) others.push(P.find((p) => p !== me)!);
			return call(me, 'create_chat', { chatId: pick(CHATS), kind: 'group', title: '', keys: keysFor([me, ...others]) });
		}
	},
	{
		name: 'add_chat_members',
		weight: 1,
		run: async () => {
			const chatId = pick(CHATS);
			const c = await chatState(chatId);
			if (!c) return [];
			const me = pick(c.members);
			const add = subset(P.filter((p) => !c.members.includes(p)), 0.6);
			return call(me, 'add_chat_members', { chatId, newEpoch: c.keyEpoch + 1, title: '', keys: keysFor([...c.members, ...add]) });
		}
	},
	{
		name: 'remove_chat_member',
		weight: 0.7,
		run: async () => {
			const chatId = pick(CHATS);
			const c = await chatState(chatId);
			if (!c || c.members.length < 2) return [];
			const me = pick(c.members);
			const target = pick(c.members.filter((m) => m !== me));
			return call(me, 'remove_chat_member', { chatId, memberDid: target, newEpoch: c.keyEpoch + 1, title: '', keys: keysFor(c.members.filter((m) => m !== target)) });
		}
	},
	{
		name: 'leave_chat',
		weight: 0.5,
		run: async () => {
			const chatId = pick(CHATS);
			const c = await chatState(chatId);
			if (!c) return [];
			return call(pick(c.members), 'leave_chat', { chatId });
		}
	},
	{
		name: 'rekey_chat',
		weight: 0.7,
		run: async () => {
			const chatId = pick(CHATS);
			const c = await chatState(chatId);
			if (!c) return [];
			return call(pick(c.members), 'rekey_chat', { chatId, newEpoch: c.keyEpoch + 1, title: '', keys: keysFor(c.members) });
		}
	},
	{
		name: 'send_chat_message',
		weight: 3,
		run: async () => {
			const chatId = pick(CHATS);
			const c = await chatState(chatId);
			if (!c) return [];
			return call(pick(c.members), 'send_chat_message', { chatId, epoch: c.keyEpoch, nonce: 'n', ciphertext: 'x', clientId: `c${clock}` });
		}
	},
	{ name: 'mark_channel_read', weight: 1, run: () => call(pick(P), 'mark_channel_read', { channelId: pick(CHANNELS), seq: Math.floor(rnd() * 10) }) },
	{ name: 'mark_chat_read', weight: 1, run: () => call(pick(P), 'mark_chat_read', { chatId: pick(CHATS), seq: Math.floor(rnd() * 10) }) },
	{ name: 'mark_notifications_read', weight: 0.5, run: () => call(pick(P), 'mark_notifications_read', { upToId: BigInt(Math.floor(rnd() * 20)) }) }
];

function chooseOp() {
	const total = OPS.reduce((a, o) => a + o.weight, 0);
	let x = rnd() * total;
	for (const o of OPS) {
		x -= o.weight;
		if (x <= 0) return o;
	}
	return OPS[0]!;
}

beforeAll(async () => {
	t = await createTestDb('social_hub_differential');
	index = await createPgServiceIndex({ db: t.sql, changes: sink, now, log: keptLog(), pingMs: 60_000 });
	for (const did of P) {
		await index.putUser({ did, handle: did, displayName: did, avatarUrl: '', bio: '', e2eePublicKey: `pk-${did}`, createdAt: 1, updatedAt: 1 });
		await index.putUserPrivate({ did, onboarded: true, keyBackup: '', location: '' });
	}
	for (const g of G) await index.putGroup(groupRow(g));
});
afterAll(async () => {
	await index?.close();
	await t?.drop();
});

/** Runs `steps` random steps from `startSeed`; answers what disagreed (empty when nothing did). */
async function run(startSeed: number, steps: number) {
	seed = startSeed;
	const last = new Map<string, { canon: string; scope: ReadonlySet<string> | null }>();
	const viewMismatches: string[] = [];
	const stale: string[] = [];
	const counterIssues: string[] = [];

	const snapshot = async (step: number, opName: string, changes: readonly Change[] | null) => {
		const state = await loadState(t.sql);
		const m = model(state);
		await Promise.all(
			P.flatMap((me) =>
				SUBS.map(async ([view, args]) => {
					const checked = viewArgs(view, args);
					const got = await runView(t.sql, view, checked, me);
					const expected = m[view]!(me, args as unknown[]);
					const key = `${me} ${view} ${JSON.stringify(args)}`;
					const c = canon(got.rows);
					if (c !== canon(expected)) viewMismatches.push(`step ${step} after ${opName}: ${key}\n  got:      ${c}\n  expected: ${canon(expected)}`);
					const before = last.get(key);
					if (changes && before && before.canon !== c && !changes.some((ch) => affects(ch, view, checked as unknown[], me, before.scope))) {
						stale.push(`step ${step} after ${opName}: ${key} changed but no change re-runs it. changes=${JSON.stringify(changes)}`);
					}
					last.set(key, { canon: c, scope: got.scope });
				})
			)
		);
		// Counters, as the module keeps them (counted afresh).
		for (const g of state.group!) {
			const bots = new Set(state.role!.filter((r) => r.groupDid === g.did && r.isBot).map((r) => r.roleId));
			const n = state.membership!.filter((m2) => m2.groupDid === g.did && !(bots.size > 0 && stringArray(m2.roles).some((r) => bots.has(r)))).length;
			if (n !== g.memberCount) counterIssues.push(`step ${step} after ${opName}: group ${g.did} memberCount ${g.memberCount} != ${n}`);
		}
		for (const e of state.event!) {
			const n = state.rsvp!.filter((r) => r.eventUri === e.uri && r.status === 'going').length;
			if (n !== e.goingCount) counterIssues.push(`step ${step} after ${opName}: event ${e.uri} goingCount ${e.goingCount} != ${n}`);
		}
	};

	await snapshot(0, 'start', null);
	for (let step = 1; step <= steps; step++) {
		clock += 1000;
		const op = chooseOp();
		const changes = await op.run();
		await snapshot(step, op.name, changes);
		if (viewMismatches.length + stale.length + counterIssues.length > 20) break;
	}
	await expectCopyMatches(index, t.sql);
	return { viewMismatches: viewMismatches.slice(0, 5), stale: stale.slice(0, 5), counters: counterIssues.slice(0, 5) };
}

const nothingWrong = { viewMismatches: [], stale: [], counters: [] };
const chosenSeed = process.env.SOCIAL_DIFF_SEED;

if (chosenSeed) {
	test(`seed ${chosenSeed}`, async () => expect(await run(Number(chosenSeed), Number(process.env.SOCIAL_DIFF_STEPS ?? 1000))).toEqual(nothingWrong), 600_000);
} else {
	// Each sequence continues from the state the one before left.
	for (const s of [12345, 4242]) {
		test(`views match the model, and every change a subscriber sees re-runs their subscription (seed ${s})`, async () => {
			expect(await run(s, 150)).toEqual(nothingWrong);
		}, 60_000);
	}
}
