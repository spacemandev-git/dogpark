/**
 * One contract, two implementations: the same scenarios run against the in-memory `FakeServer`
 * that `@dogpark/client`'s tests use, and against the real hub on Postgres through the
 * real transport over a real socket. Each step waits for the same rows on both, so where the fake
 * and the hub disagree about who sees what, one of the two runs fails.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { FakeServer } from '@dogpark/client/testing';
import type { RealtimeClient, ViewArgs, ViewName, ViewRow } from '@dogpark/index';
import type postgres from 'postgres';
import { createSql } from '../../db/client.ts';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { addUser, serveHub, write, type HubServer } from './testing.ts';

interface Backend {
	name: string;
	client(did: string): RealtimeClient;
	user(did: string): Promise<void>;
	group(did: string, visibility: 'public' | 'private'): Promise<void>;
	role(groupDid: string, roleId: string, powers: string[]): Promise<void>;
	member(groupDid: string, did: string, roles: string[]): Promise<void>;
	leave(groupDid: string, did: string): Promise<void>;
	post(groupDid: string, seq: number, author: string): Promise<string>;
	hidePost(uri: string): Promise<void>;
	comment(postUri: string, uri: string, author: string, groupDid: string): Promise<void>;
	vote(postUri: string, voter: string, groupDid: string): Promise<void>;
	/** A client as from `community`'s app, which lists to them what `list` last set. */
	appClient(did: string, community: string): RealtimeClient;
	/** Sets the groups `community`'s app lists to `did` (as adding or removing an outside group does). */
	list(community: string, did: string, groups: string[]): Promise<void>;
}

/** What each community's app lists to each person, for both backends: `${community} ${did}`. */
const lenses = new Map<string, string[]>();
const lensKey = (community: string, did: string) => `${community} ${did}`;

function fakeBackend(): Backend {
	const server = new FakeServer();
	const at = 1;
	return {
		name: 'FakeServer',
		client: (did) => server.connect(did),
		user: async (did) =>
			server.write((t) => {
				t.user.push({ did, handle: `${did}.test`, displayName: did, avatarUrl: '', bio: '', e2eePublicKey: `pk-${did}`, createdAt: at, updatedAt: at });
				t.userPrivate.push({ did, onboarded: true, keyBackup: '', location: '' });
			}),
		group: async (did, visibility) =>
			server.write((t) => {
				t.group.push({ did, handle: did, name: did, description: '', avatarUrl: '', bannerUrl: '', visibility, joinPolicy: 'open', listed: false, memberCount: 0, postSeq: 0, createdAt: at, updatedAt: at, area: '', createGroups: '' });
			}),
		role: async (groupDid, roleId, powers) =>
			server.write((t) => {
				t.role.push({ id: `${groupDid}#${roleId}`, groupDid, roleId, name: roleId, description: '', color: '', emoji: '', powers: JSON.stringify(powers), permissions: '[]', canAssign: '[]', isDefault: false, isBot: false, position: 0 });
			}),
		member: async (groupDid, did, roles) =>
			server.write((t) => {
				t.membership.push({ id: `${groupDid}#${did}`, groupDid, memberDid: did, roles: JSON.stringify(roles), joinedAt: at, confirmed: true });
			}),
		leave: async (groupDid, did) =>
			server.write((t) => {
				t.membership = t.membership.filter((m) => !(m.groupDid === groupDid && m.memberDid === did));
			}),
		post: async (groupDid, seq, author) => {
			const uri = `at:space/${groupDid}/post/${seq}`;
			server.write((t) => {
				t.post.push({ uri, groupDid, seq, authorDid: author, text: '', facets: '', media: '', embed: '', createdAt: seq, editedAt: 0, commentCount: 0, hidden: false, poll: '', pollTally: '' });
				t.group.find((g) => g.did === groupDid)!.postSeq = seq;
			});
			return uri;
		},
		hidePost: async (uri) => server.write((t) => void (t.post.find((p) => p.uri === uri)!.hidden = true)),
		comment: async (postUri, uri, author, groupDid) =>
			server.write((t) => {
				t.comment.push({ uri, postUri, parentUri: '', groupDid, authorDid: author, text: '', facets: '', media: '', embed: '', depth: 0, createdAt: 1, editedAt: 0, hidden: false });
			}),
		vote: async (postUri, voter, groupDid) =>
			server.write((t) => {
				t.pollVote.push({ id: `${postUri}#${voter}`, postUri, groupDid, voterDid: voter, option: 0, votedAt: 1 });
			}),
		appClient: (did, community) => server.connect(did, { lens: () => lenses.get(lensKey(community, did)) ?? [] }),
		list: async (community, did, groups) => {
			lenses.set(lensKey(community, did), groups);
			server.write(() => {});
		}
	};
}

function hubBackend(db: postgres.Sql, s: HubServer): Backend {
	const w = (fn: Parameters<typeof write>[2]) => write(db, s.hub, fn);
	return {
		name: 'hub',
		client: (did) => s.client(did),
		user: (did) => addUser(db, s.hub, did),
		group: (did, visibility) =>
			w(async (tx, changes) => {
				await tx`INSERT INTO social_groups (did, handle, visibility, listed, post_seq) VALUES (${did}, ${did}, ${visibility}, false, 0)`;
				changes.touch({ table: 'group', groupDid: did });
			}),
		role: (groupDid, roleId, powers) =>
			w(async (tx, changes) => {
				await tx`INSERT INTO social_roles (group_did, role_id, powers) VALUES (${groupDid}, ${roleId}, ${JSON.stringify(powers)})`;
				changes.touch({ table: 'role', groupDid });
			}),
		member: (groupDid, did, roles) =>
			w(async (tx, changes) => {
				await tx`INSERT INTO social_memberships (group_did, member_did, roles) VALUES (${groupDid}, ${did}, ${JSON.stringify(roles)})`;
				changes.touch({ table: 'membership', groupDid, did });
			}),
		leave: (groupDid, did) =>
			w(async (tx, changes) => {
				await tx`DELETE FROM social_memberships WHERE group_did = ${groupDid} AND member_did = ${did}`;
				changes.touch({ table: 'membership', groupDid, did });
			}),
		post: async (groupDid, seq, author) => {
			const uri = `at:space/${groupDid}/post/${seq}`;
			await w(async (tx, changes) => {
				await tx`INSERT INTO social_posts (uri, group_did, seq, author_did, created_at) VALUES (${uri}, ${groupDid}, ${seq}, ${author}, ${seq})`;
				await tx`UPDATE social_groups SET post_seq = ${seq} WHERE did = ${groupDid}`;
				changes.touch({ table: 'post', groupDid, postUri: uri }, { table: 'group', groupDid });
			});
			return uri;
		},
		hidePost: (uri) =>
			w(async (tx, changes) => {
				const [p] = await tx<{ groupDid: string }[]>`UPDATE social_posts SET hidden = true WHERE uri = ${uri} RETURNING group_did`;
				changes.touch({ table: 'post', groupDid: p!.groupDid, postUri: uri });
			}),
		comment: (postUri, uri, author, groupDid) =>
			w(async (tx, changes) => {
				await tx`INSERT INTO social_comments (uri, post_uri, group_did, author_did) VALUES (${uri}, ${postUri}, ${groupDid}, ${author})`;
				changes.touch({ table: 'comment', groupDid, postUri });
			}),
		vote: (postUri, voter, groupDid) =>
			w(async (tx, changes) => {
				await tx`INSERT INTO social_poll_votes (post_uri, voter_did, group_did, option, voted_at) VALUES (${postUri}, ${voter}, ${groupDid}, 0, 1)`;
				changes.touch({ table: 'poll_vote', groupDid, postUri, did: voter });
			}),
		appClient: (did, community) => s.client(did, undefined, { community }),
		list: async (community, did, groups) => {
			lenses.set(lensKey(community, did), groups);
			await w(async (_tx, changes) => changes.touch({ table: 'community', communityId: community, did }));
		}
	};
}

async function until<T>(read: () => T, ok: (v: T) => boolean, what: string, ms = 5000): Promise<T> {
	const start = Date.now();
	for (;;) {
		const v = read();
		if (ok(v)) return v;
		if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${what}; last: ${JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `${x}n` : x))}`);
		await new Promise((r) => setTimeout(r, 5));
	}
}

/** Keeps a view open and waits for it to show a given answer. */
function watch<V extends ViewName>(c: RealtimeClient, view: V, args: ViewArgs<V>) {
	let rows: ViewRow<V>[] | null = null;
	c.subscribe(view, args, (r) => (rows = r));
	return {
		/** Waits until `pick` of the rows, sorted, equals `want`. */
		is: async (pick: (row: ViewRow<V>) => string | number, want: (string | number)[], what = view as string) => {
			const sorted = (r: ViewRow<V>[]) => r.map(pick).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
			await until(() => rows, (r) => r !== null && JSON.stringify(sorted(r)) === JSON.stringify([...want].sort()), `${what} = ${JSON.stringify(want)}`);
		}
	};
}

/** The error a call is refused with, or null. */
async function refusal(p: Promise<void>): Promise<string | null> {
	try {
		await p;
		return null;
	} catch (error) {
		return (error as Error).message;
	}
}

let t: TestDb;
let db: postgres.Sql;
let s: HubServer;
let fixtures: (() => Backend)[];

beforeAll(async () => {
	t = await createTestDb('social_hub_contract');
	db = createSql(t.url, { max: 8 });
	s = serveHub(db, { lensOf: (community, did) => (community === null ? null : (lenses.get(lensKey(community, did)) ?? [])) });
	fixtures = [fakeBackend, () => hubBackend(db, s)];
});
afterAll(async () => {
	await s?.stop();
	await db?.end({ timeout: 2 });
	await t?.drop();
});

let run = 0;

for (const which of ['FakeServer', 'hub'] as const) {
	const backend = () => fixtures[which === 'FakeServer' ? 0 : 1]!();

	describe(`${which}`, () => {
		test('group feed: post, hide, comment and vote, as member, non-member and moderator', async () => {
			const b = backend();
			const n = ++run;
			const [G, mem, mod, author, out] = ['group', 'mem', 'mod', 'author', 'out'].map((x) => `did:plc:${x}${n}`) as [string, string, string, string, string];
			for (const did of [mem, mod, author, out]) await b.user(did);
			await b.group(G, 'private');
			await b.role(G, 'member', []);
			await b.role(G, 'mods', ['moderate']);
			await b.member(G, mem, ['member']);
			await b.member(G, mod, ['member', 'mods']);
			await b.member(G, author, ['member']);
			const p1 = await b.post(G, 1, author);
			const p2 = await b.post(G, 2, author);
			const p3 = await b.post(G, 3, author);
			const c = { mem: b.client(mem), mod: b.client(mod), author: b.client(author), out: b.client(out) };
			const seq = (p: { seq: number }) => p.seq;
			const uri = (x: { uri: string }) => x.uri;
			const feeds = { mem: watch(c.mem, 'group_posts', [G, 2]), mod: watch(c.mod, 'group_posts', [G, 2]), author: watch(c.author, 'group_posts', [G, 2]), out: watch(c.out, 'group_posts', [G, 2]) };
			const threads = { mem: watch(c.mem, 'post_comments', [p1]), mod: watch(c.mod, 'post_comments', [p1]), author: watch(c.author, 'post_comments', [p1]), out: watch(c.out, 'post_comments', [p1]) };
			const votes = watch(c.mem, 'my_poll_votes', []);
			const permalink = watch(c.mem, 'post_by_uri', [p3]);

			await feeds.mem.is(seq, [2, 3]);
			await feeds.mod.is(seq, [2, 3]);
			await feeds.out.is(seq, []);
			await permalink.is(uri, [p3]);

			// Hidden: a member's page walks back past it; its author and moderators still see it.
			await b.hidePost(p3);
			await feeds.mem.is(seq, [1, 2], 'member feed after hiding');
			await feeds.author.is(seq, [2, 3]);
			await feeds.mod.is(seq, [2, 3]);
			await feeds.out.is(seq, []);
			await permalink.is(uri, [], 'member permalink of a hidden post');

			await b.comment(p1, `${p1}/c1`, mem, G);
			await threads.mem.is(uri, [`${p1}/c1`]);
			await threads.out.is(uri, []);

			// A hidden post's thread goes with it, except for its author and moderators.
			await b.hidePost(p1);
			await threads.mem.is(uri, [], 'member thread of a hidden post');
			await threads.mod.is(uri, [`${p1}/c1`]);
			await threads.author.is(uri, [`${p1}/c1`]);

			await b.vote(p2, mem, G);
			await votes.is((v) => v.postUri, [p2]);

			// Leaving: the group's posts and the votes in it go from what they read.
			await b.leave(G, mem);
			await feeds.mem.is(seq, [], 'feed after leaving');
			await votes.is((v) => v.postUri, [], 'votes after leaving');
			await threads.mem.is(uri, []);
			for (const x of Object.values(c)) x.close();
		});

		test('a community’s app lists its groups and the ones added to it, live; reading is still membership’s', async () => {
			const b = backend();
			const n = ++run;
			const [A, B, P, mem, out] = ['ga', 'gb', 'gp', 'mem', 'out'].map((x) => `did:plc:${x}${n}`) as [string, string, string, string, string];
			for (const did of [mem, out]) await b.user(did);
			for (const g of [A, B]) {
				await b.group(g, 'public');
				await b.role(g, 'member', []);
				await b.member(g, mem, ['member']);
			}
			await b.group(P, 'private');
			await b.role(P, 'member', []);
			await b.post(A, 1, mem);
			await b.post(B, 1, mem);
			await b.post(P, 1, mem);
			await b.list('a', mem, [A]);
			await b.list('a', out, [A, P]);
			const c = { mem: b.appClient(mem, 'a'), out: b.appClient(out, 'a') };
			const did = (g: { did: string }) => g.did;
			const groupOf = (p: { groupDid: string }) => p.groupDid;
			const groups = watch(c.mem, 'my_groups', []);
			const home = watch(c.mem, 'home_posts', [5]);
			const permalink = watch(c.mem, 'group_posts', [B, 5]);
			await groups.is(did, [A]);
			await home.is(groupOf, [A]);
			await permalink.is(groupOf, [B], 'a group outside the lens still reads by link');

			await b.list('a', mem, [A, B]); // added
			await groups.is(did, [A, B], 'groups after adding B');
			await home.is(groupOf, [A, B], 'feed after adding B');
			await b.list('a', mem, [A]); // removed
			await groups.is(did, [A], 'groups after removing B');
			await home.is(groupOf, [A], 'feed after removing B');

			// A private group in the lens is still nothing to a non-member.
			await watch(c.out, 'home_posts', [5]).is(groupOf, []);
			await watch(c.out, 'group_posts', [P, 5]).is(groupOf, []);
			// Leaving ends it, lens or no lens.
			await b.list('a', mem, [A, B]);
			await groups.is(did, [A, B]);
			await b.leave(B, mem);
			await groups.is(did, [A], 'groups after leaving B');
			await home.is(groupOf, [A], 'feed after leaving B');
			for (const x of Object.values(c)) x.close();
		});

		test('chat lifecycle: create, send, add someone who sees nothing earlier, keys only to their recipient, leave, rekey', async () => {
			const b = backend();
			const n = ++run;
			const [ann, ben, cat] = ['ann', 'ben', 'cat'].map((x) => `did:plc:${x}${n}`) as [string, string, string];
			for (const did of [ann, ben, cat]) await b.user(did);
			const c = { ann: b.client(ann), ben: b.client(ben), cat: b.client(cat) };
			const k = (epoch: number, dids: string[]) => dids.map((did) => ({ did, wrappedKey: `k${epoch}-${did}` }));
			const chatId = `chat-${n}-${crypto.randomUUID()}`.slice(0, 64);
			const seq = (m: { seq: number }) => m.seq;
			const key = (x: { epoch: number; recipientDid: string }) => `${x.epoch}:${x.recipientDid}`;
			const id = (x: { id: string }) => x.id;

			await c.ann.call('create_chat', { chatId, kind: 'group', title: 't1', keys: k(1, [ann, ben]) });
			const send = (who: RealtimeClient, epoch: number, text: string) => who.call('send_chat_message', { chatId, epoch, nonce: 'n', ciphertext: text, clientId: `${text}` });
			await send(c.ann, 1, 'one');
			await send(c.ann, 1, 'two');
			await send(c.ann, 1, 'two'); // a retry: stored once
			const annMessages = watch(c.ann, 'chat_messages', [chatId, 50]);
			const catMessages = watch(c.cat, 'chat_messages', [chatId, 50]);
			const benKeys = watch(c.ben, 'my_chat_keys', []);
			const catKeys = watch(c.cat, 'my_chat_keys', []);
			const benChats = watch(c.ben, 'my_chats', []);
			await annMessages.is(seq, [1, 2]);
			await catMessages.is(seq, [], 'an outsider reading the chat');
			await benKeys.is(key, [`1:${ben}`]);

			expect(await refusal(c.ben.call('add_chat_members', { chatId, newEpoch: 2, title: 't2', keys: k(2, [ann, ben, cat]) }))).toBe('Only the owner or an admin can do this.');
			await c.ann.call('add_chat_members', { chatId, newEpoch: 2, title: 't2', keys: k(2, [ann, ben, cat]) });
			expect(await refusal(c.ann.call('add_chat_members', { chatId, newEpoch: 2, title: 't2', keys: k(2, [ann, ben, cat]) }))).toBe('StaleEpoch: someone else changed this chat first. Try again.');
			expect(await refusal(send(c.ben, 1, 'late'))).toBe('StaleEpoch: the chat key changed. Try again.');
			await send(c.ben, 2, 'three');
			// Cat sees from the moment she joined, and holds only the key sealed to her.
			await catMessages.is(seq, [3], 'the new member');
			await catKeys.is(key, [`2:${cat}`]);
			await benKeys.is(key, [`1:${ben}`, `2:${ben}`]);

			await c.ben.call('leave_chat', { chatId });
			await benChats.is(id, [], 'chats of one who left');
			await benKeys.is(key, [], 'keys of one who left');
			expect(await refusal(send(c.ann, 3, 'four'))).toBe('StaleEpoch: this chat is waiting for a new key. Try again.');
			// Leaving moved the chat to epoch 3 with no key; whoever remains supplies epoch 4.
			expect(await refusal(c.cat.call('rekey_chat', { chatId, newEpoch: 3, title: 't3', keys: k(3, [ann, cat]) }))).toBe('StaleEpoch: someone else changed this chat first. Try again.');
			expect(await refusal(c.cat.call('rekey_chat', { chatId, newEpoch: 4, title: 't3', keys: k(4, [ann, ben, cat]) }))).toBe('Seal the new key to exactly the people in the chat.');
			await c.cat.call('rekey_chat', { chatId, newEpoch: 4, title: 't3', keys: k(4, [ann, cat]) });
			await send(c.ann, 4, 'four');
			await annMessages.is(seq, [1, 2, 3, 4]);
			await catMessages.is(seq, [3, 4]);
			await catKeys.is(key, [`2:${cat}`, `4:${cat}`]);
			const annChat = watch(c.ann, 'my_chats', []);
			// Cat is not an owner or admin, so her key left the title as it was, under epoch 2's key.
			await annChat.is((x) => `${x.keyEpoch}/${x.keyedEpoch}/${x.title}/${x.titleEpoch}/${x.messageSeq}`, ['4/4/t2/2/4']);
			for (const x of Object.values(c)) x.close();
		});
	});
}
