/**
 * The 13 client calls against a real Postgres, through the real transport and a real server: every
 * refusal with its message, the epoch and quota rules, concurrency, and the chat cases ported from
 * the earlier implementation's own tests ("one DM per pair", "send, de-duplicate, delete, stale
 * epochs, removal and addition", "one person can start only so many chats in an hour").
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { dmChatId } from '@dogpark/crypto';
import type { RealtimeClient, ViewArgs, ViewName, ViewRow } from '@dogpark/index';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { createSql } from '../../db/client.ts';
import type postgres from 'postgres';
import { addUser, serveHub, write, type HubServer } from './testing.ts';
import { CHATS_PER_WINDOW, QUOTA_WINDOW_MS, sweepChatBookkeeping } from './calls.ts';
import { noopSink, withChanges } from '../db/index.ts';
import { createWrites } from '../index/writes.ts';

let t: TestDb;
let wide: postgres.Sql;
let s: HubServer;

const ann = 'did:plc:ann';
const ben = 'did:plc:ben';
const cat = 'did:plc:cat';
const dan = 'did:plc:dan';
const nokey = 'did:plc:nokey';
const keys = (epoch: number, dids: string[]) => dids.map((did) => ({ did, wrappedKey: `k${epoch}-${did}` }));

beforeAll(async () => {
	t = await createTestDb('social_hub_calls');
	wide = createSql(t.url, { max: 12 });
	s = serveHub(wide);
	for (const d of [ann, ben, cat, dan]) await addUser(t.sql, s.hub, d);
	await addUser(t.sql, s.hub, nokey, '');
});
afterAll(async () => {
	await s?.stop();
	await wide?.end({ timeout: 2 });
	await t?.drop();
});

async function until<T>(read: () => T | Promise<T>, test: (v: T) => boolean, what: string, ms = 5000): Promise<T> {
	const start = Date.now();
	for (;;) {
		const v = await read();
		if (test(v)) return v;
		if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${what}; last: ${JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `${x}n` : x))}`);
		await new Promise((r) => setTimeout(r, 10));
	}
}

/** Keeps a subscription open and answers its rows as they arrive. */
function watch<V extends ViewName>(c: RealtimeClient, view: V, args: ViewArgs<V>) {
	let rows: ViewRow<V>[] | null = null;
	let deliveries = 0;
	const off = c.subscribe(view, args, (r) => {
		rows = r;
		deliveries++;
	});
	return {
		off,
		get: () => rows,
		count: () => deliveries,
		until: (test: (rows: ViewRow<V>[]) => boolean, what = view) => until(() => rows, (r) => r !== null && test(r), what) as Promise<ViewRow<V>[]>
	};
}

/** Waits until at least `n` sessions of this database wait on a lock. */
async function untilWaiting(n: number): Promise<void> {
	await until(
		async () => (await t.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)[0]!.n,
		(waiting) => waiting >= n,
		`${n} transactions waiting on a lock`,
		3000
	);
}

const connected = (c: RealtimeClient) => until(() => c.status(), (st) => st === 'connected', 'connect');

async function member(chatId: string, did: string) {
	const [m] = await t.sql`SELECT role, last_read_seq, muted, joined_seq FROM social_chat_members WHERE chat_id = ${chatId} AND member_did = ${did}`;
	return m;
}

describe('chats (ported)', () => {
	test('one DM per pair', async () => {
		const a = s.client(ann);
		const b = s.client(ben);
		await connected(a);
		await connected(b);
		const dm = dmChatId(ann, ben);
		expect(dmChatId(ben, ann)).toBe(dm);
		await a.call('create_chat', { chatId: dm, kind: 'dm', title: '', keys: keys(1, [ann, ben]) });
		await expect(b.call('create_chat', { chatId: dm, kind: 'dm', title: '', keys: keys(1, [ben, ann]) })).rejects.toThrow('already exists');
		await expect(a.call('create_chat', { chatId: crypto.randomUUID(), kind: 'dm', title: '', keys: keys(1, [ann, cat]) })).rejects.toThrow('Invalid chat ID');
		await expect(a.call('create_chat', { chatId: dmChatId(ann, dan), kind: 'dm', title: '', keys: keys(1, [ann, cat]) })).rejects.toThrow('Invalid chat ID');
		await expect(a.call('create_chat', { chatId: dmChatId(ann, cat), kind: 'group', title: 't', keys: keys(1, [ann, cat]) })).rejects.toThrow('Invalid chat ID');
		await expect(a.call('create_chat', { chatId: dmChatId(ann, cat), kind: 'dm', title: 'x', keys: keys(1, [ann, cat]) })).rejects.toThrow('no title');
		await expect(a.call('create_chat', { chatId: dmChatId(ann, nokey), kind: 'dm', title: '', keys: keys(1, [ann, nokey]) })).rejects.toThrow('not set up encrypted chat');
		await expect(a.call('create_chat', { chatId: dmChatId(ben, cat), kind: 'dm', title: '', keys: keys(1, [ben, cat]) })).rejects.toThrow('Include yourself');
		const benChats = watch(b, 'my_chats', []);
		await benChats.until((r) => r.some((c) => c.id === dm));
		await expect(b.call('leave_chat', { chatId: dm })).rejects.toThrow('Only group chats');
		await expect(b.call('rekey_chat', { chatId: dm, newEpoch: 2, title: 'x', keys: keys(2, [ann, ben]) })).rejects.toThrow('no title');
		await expect(b.call('rekey_chat', { chatId: dm, newEpoch: 2, title: '', keys: keys(2, [ann, ben, cat]) })).rejects.toThrow('exactly the people in the chat');
		await b.call('rekey_chat', { chatId: dm, newEpoch: 2, title: '', keys: keys(2, [ann, ben]) });
		const rekeyed = (await benChats.until((r) => r.some((c) => c.id === dm && c.keyEpoch === 2))).find((c) => c.id === dm)!;
		expect(rekeyed.keyedEpoch).toBe(2);
		// Ben was told about the chat, as a bigint-keyed row.
		const told = await watch(b, 'my_notifications', [20]).until((r) => r.some((n) => n.kind === 'chatAdded' && n.subjectUri === dm));
		expect(typeof told[0]!.id).toBe('bigint');
		expect(s.index.notifications.some((n) => n.recipientDid === ben && n.subjectUri === dm)).toBe(true);
		a.close();
		b.close();
	});

	test('send, de-duplicate, delete, stale epochs, removal and addition', async () => {
		const a = s.client(ann);
		const b = s.client(ben);
		const c = s.client(cat);
		const d = s.client(dan);
		for (const x of [a, b, c, d]) await connected(x);
		const chatId = crypto.randomUUID();
		await a.call('create_chat', { chatId, kind: 'group', title: 'enc-title-1', keys: keys(1, [ann, ben, cat]) });
		expect((await member(chatId, ann))!.role).toBe('owner');
		// The index heard of the chat before the call answered.
		expect(s.index.refreshed.some((batch) => batch.some((ch) => ch.table === 'chat_member' && ch.chatId === chatId))).toBe(true);

		const send = (x: RealtimeClient, epoch: number, text: string, clientId = '') =>
			x.call('send_chat_message', { chatId, epoch, nonce: `n-${text}`, ciphertext: `ct-${text}`, clientId });
		await send(a, 1, 'one', 'cid-1');
		await send(a, 1, 'one', 'cid-1'); // A retry lands once.
		await send(b, 1, 'two');
		await send(c, 1, 'three');
		await expect(send(a, 2, 'future')).rejects.toThrow('StaleEpoch');
		await expect(send(d, 1, 'intruder')).rejects.toThrow('You are not in this chat.');
		expect(s.index.chatMessages.filter((m) => m.chatId === chatId)).toHaveLength(3);

		const catMessages = watch(c, 'chat_messages', [chatId, 50]);
		expect((await catMessages.until((r) => r.length === 3)).map((m) => m.seq).sort()).toEqual([1, 2, 3]);

		await expect(b.call('delete_chat_message', { chatId, seq: 1 })).rejects.toThrow('only your own');
		await a.call('delete_chat_message', { chatId, seq: 1 });
		const blanked = await catMessages.until((r) => r.some((m) => m.seq === 1 && m.deleted));
		expect(blanked.find((m) => m.seq === 1)!.ciphertext).toBe('');

		await expect(a.call('remove_chat_member', { chatId, memberDid: cat, newEpoch: 3, title: 't', keys: keys(3, [ann, ben]) })).rejects.toThrow('StaleEpoch');
		await expect(a.call('remove_chat_member', { chatId, memberDid: cat, newEpoch: 2, title: 't', keys: keys(2, [ann, ben, cat]) })).rejects.toThrow(
			'exactly the people who remain'
		);
		await expect(b.call('remove_chat_member', { chatId, memberDid: cat, newEpoch: 2, title: 't', keys: keys(2, [ann, ben]) })).rejects.toThrow('Only the owner or an admin');
		await expect(b.call('remove_chat_member', { chatId, memberDid: ann, newEpoch: 2, title: 't', keys: keys(2, [ben, cat]) })).rejects.toThrow('Only the owner or an admin');

		const catKeys = watch(c, 'my_chat_keys', []);
		await catKeys.until((r) => r.some((k) => k.chatId === chatId));
		const catChats = watch(c, 'my_chats', []);
		await catChats.until((r) => r.some((x) => x.id === chatId));
		await a.call('remove_chat_member', { chatId, memberDid: cat, newEpoch: 2, title: 'enc-title-2', keys: keys(2, [ann, ben]) });
		// The removed member loses the messages and every key of the chat: empty sets, not silence.
		await catMessages.until((r) => r.length === 0);
		await catKeys.until((r) => !r.some((k) => k.chatId === chatId));
		await catChats.until((r) => !r.some((x) => x.id === chatId));
		await expect(send(c, 2, 'after')).rejects.toThrow('You are not in this chat.');
		await expect(send(b, 1, 'stale')).rejects.toThrow('StaleEpoch');
		await send(b, 2, 'four');

		await a.call('add_chat_members', { chatId, newEpoch: 3, title: 'enc-title-3', keys: keys(3, [ann, ben, dan]) });
		const danMessages = watch(d, 'chat_messages', [chatId, 50]);
		expect(await danMessages.until(() => true)).toEqual([]);
		// One subscription per view and arguments on a connection: the server refuses a duplicate.
		const danKeysWatch = watch(d, 'my_chat_keys', []);
		const danKeys = await danKeysWatch.until((r) => r.some((k) => k.chatId === chatId));
		expect(danKeys.filter((k) => k.chatId === chatId).map((k) => k.epoch)).toEqual([3]);
		await send(d, 3, 'five');
		expect((await danMessages.until((r) => r.length === 1))[0]!.seq).toBe(5);
		const members = await watch(d, 'my_chat_members', []).until((r) => r.filter((m) => m.chatId === chatId).length === 3);
		expect(members.find((m) => m.memberDid === dan)!.joinedSeq).toBe(4);

		const annKeys = await watch(a, 'my_chat_keys', []).until((r) => r.filter((k) => k.chatId === chatId).length === 3);
		expect(annKeys.filter((k) => k.chatId === chatId).map((k) => k.epoch).sort()).toEqual([1, 2, 3]);
		await watch(a, 'chat_messages', [chatId, 50]).until((r) => r.length === 5);
		expect((await watch(a, 'chat_messages', [chatId, 2]).until((r) => r.length === 2)).map((m) => m.seq)).toEqual([4, 5]);

		await d.call('mark_chat_read', { chatId, seq: 99 });
		await d.call('set_chat_muted', { chatId, muted: true });
		expect(await member(chatId, dan)).toMatchObject({ lastReadSeq: 5, muted: true });
		// A read marker never moves back.
		await d.call('mark_chat_read', { chatId, seq: 2 });
		expect((await member(chatId, dan))!.lastReadSeq).toBe(5);

		await expect(b.call('set_chat_member_role', { chatId, memberDid: dan, role: 'admin' })).rejects.toThrow('Only the owner');
		await expect(a.call('set_chat_member_role', { chatId, memberDid: dan, role: 'boss' })).rejects.toThrow('Unknown chat role.');
		await expect(a.call('set_chat_member_role', { chatId, memberDid: cat, role: 'admin' })).rejects.toThrow('That person is not in this chat.');
		await expect(a.call('set_chat_member_role', { chatId, memberDid: ann, role: 'admin' })).rejects.toThrow('Hand ownership to someone else first.');
		await a.call('set_chat_member_role', { chatId, memberDid: ben, role: 'owner' });
		expect((await member(chatId, ben))!.role).toBe('owner');
		expect((await member(chatId, ann))!.role).toBe('admin');
		await a.call('rename_chat', { chatId, title: 'enc-title-renamed' });
		await expect(d.call('rename_chat', { chatId, title: 'nope' })).rejects.toThrow('Only the owner or an admin');
		await expect(a.call('rename_chat', { chatId, title: 'x'.repeat(1025) })).rejects.toThrow('The title is too long.');

		await expect(a.call('remove_chat_member', { chatId, memberDid: ann, newEpoch: 4, title: 'enc-title-4', keys: keys(4, [ben, dan]) })).rejects.toThrow('leave it');
		await expect(a.call('remove_chat_member', { chatId, memberDid: ben, newEpoch: 4, title: 't', keys: keys(4, [ann, dan]) })).rejects.toThrow('The owner cannot be removed.');
		const annChats = watch(a, 'my_chats', []);
		const chatNow = async (epoch: number) => (await annChats.until((r) => r.some((x) => x.id === chatId && x.keyEpoch === epoch))).find((x) => x.id === chatId)!;
		expect((await chatNow(3)).keyedEpoch).toBe(3);
		await d.call('leave_chat', { chatId });
		expect(await member(chatId, dan)).toBeUndefined();
		await danKeysWatch.until((r) => !r.some((k) => k.chatId === chatId));

		expect((await chatNow(4)).keyedEpoch).toBe(3);
		await expect(send(a, 4, 'no key yet')).rejects.toThrow('waiting for a new key');
		await expect(send(a, 3, 'the key dan holds')).rejects.toThrow('StaleEpoch');
		await expect(a.call('add_chat_members', { chatId, newEpoch: 4, title: 't', keys: keys(4, [ann, ben, dan, cat]) })).rejects.toThrow('StaleEpoch');
		const rekey = (x: RealtimeClient, newEpoch: number, dids: string[]) => x.call('rekey_chat', { chatId, newEpoch, title: `enc-title-${newEpoch}`, keys: keys(newEpoch, dids) });
		await expect(rekey(d, 5, [ann, ben])).rejects.toThrow('You are not in this chat.');
		await expect(rekey(b, 4, [ann, ben])).rejects.toThrow('StaleEpoch');
		await expect(rekey(b, 5, [ann, ben, dan])).rejects.toThrow('exactly the people in the chat');
		await rekey(a, 5, [ann, ben]);
		const rekeyed = await chatNow(5);
		expect(rekeyed.keyedEpoch).toBe(5);
		expect(rekeyed.title).toBe('enc-title-5');
		await send(b, 5, 'six');
		const benKeys = await watch(b, 'my_chat_keys', []).until((r) => r.some((k) => k.chatId === chatId && k.epoch === 5));
		expect(benKeys.filter((k) => k.chatId === chatId).map((k) => k.epoch).sort()).toEqual([1, 2, 3, 5]);
		expect(benKeys.find((k) => k.chatId === chatId && k.epoch === 5)!.wrappedBy).toBe(ann);

		// When the owner leaves, the longest-standing admin takes over. The last one out ends the chat.
		await b.call('leave_chat', { chatId });
		expect((await member(chatId, ann))!.role).toBe('owner');
		expect((await chatNow(6)).keyedEpoch).toBe(5);
		await a.call('leave_chat', { chatId });
		await annChats.until((r) => !r.some((x) => x.id === chatId));
		expect(await t.sql`SELECT 1 FROM social_chats WHERE id = ${chatId}`).toHaveLength(0);
		expect(await t.sql`SELECT 1 FROM social_chat_messages WHERE chat_id = ${chatId}`).toHaveLength(0);
		for (const x of [a, b, c, d]) x.close();
	}, 30_000);

	test('one person can start only so many chats in an hour', async () => {
		const busy = 'did:plc:busy';
		await addUser(t.sql, s.hub, busy);
		const x = s.client(busy);
		const a = s.client(ann);
		const start = (y: RealtimeClient, me: string, other: string) => y.call('create_chat', { chatId: crypto.randomUUID(), kind: 'group', title: '', keys: keys(1, [me, other]) });
		for (let i = 0; i < CHATS_PER_WINDOW; i++) await start(x, busy, ben);
		await expect(start(x, busy, ben)).rejects.toThrow('a lot of chats');
		// A refused call leaves no chat behind, and holds nobody else back.
		await expect(x.call('create_chat', { chatId: dmChatId(busy, cat), kind: 'dm', title: '', keys: keys(1, [busy, cat]) })).rejects.toThrow('a lot of chats');
		await start(a, ann, ben);
		expect((await watch(x, 'my_chats', []).until((r) => r.length === CHATS_PER_WINDOW)).length).toBe(CHATS_PER_WINDOW);
		// An hour on, the window starts again.
		await t.sql`UPDATE social_chat_quota SET window_start = window_start - ${QUOTA_WINDOW_MS} WHERE did = ${busy}`;
		await start(x, busy, ben);
		x.close();
		a.close();
	}, 30_000);

	test('people named: at most 500 an hour, counted across starts and additions', async () => {
		const many = 'did:plc:many';
		await addUser(t.sql, s.hub, many);
		const others = Array.from({ length: 250 }, (_, i) => `did:plc:p${i}`);
		await write(t.sql, null, async (tx) => {
			for (const d of others) await tx`INSERT INTO social_users (did, e2ee_public_key) VALUES (${d}, 'pk') ON CONFLICT DO NOTHING`;
		});
		const chat1 = crypto.randomUUID();
		await expect(s.hub.call(many, 'create_chat', { chatId: chat1, kind: 'group', title: '', keys: keys(1, [many, ...others]) })).rejects.toThrow('at most 250 people');
		await s.hub.call(many, 'create_chat', { chatId: chat1, kind: 'group', title: '', keys: keys(1, [many, ...others.slice(0, 249)]) });
		const chat2 = crypto.randomUUID();
		await s.hub.call(many, 'create_chat', { chatId: chat2, kind: 'group', title: '', keys: keys(1, [many, ...others.slice(0, 249)]) });
		// 498 named so far; three more is too many.
		const chat3 = crypto.randomUUID();
		await expect(s.hub.call(many, 'create_chat', { chatId: chat3, kind: 'group', title: '', keys: keys(1, [many, ...others.slice(0, 3)]) })).rejects.toThrow('a lot of chats');
		await s.hub.call(many, 'create_chat', { chatId: chat3, kind: 'group', title: '', keys: keys(1, [many, ...others.slice(0, 2)]) });
		await expect(s.hub.call(many, 'add_chat_members', { chatId: chat3, newEpoch: 2, title: '', keys: keys(2, [many, ...others.slice(0, 3)]) })).rejects.toThrow('a lot of chats');
	}, 30_000);
});

describe('refusals and limits', () => {
	test('create_chat: shape, keys, size and kind', async () => {
		const call = (args: Parameters<typeof s.hub.call<'create_chat'>>[2]) => s.hub.call(ann, 'create_chat', args);
		await expect(call({ chatId: 'short', kind: 'group', title: '', keys: keys(1, [ann, ben]) })).rejects.toThrow('Invalid chat ID.');
		await expect(call({ chatId: 'abcdefgh-1', kind: 'room', title: '', keys: keys(1, [ann, ben]) })).rejects.toThrow('A chat is a dm or a group.');
		await expect(call({ chatId: 'abcdefgh-2', kind: 'group', title: 'x'.repeat(1025), keys: keys(1, [ann, ben]) })).rejects.toThrow('The title is too long.');
		await expect(call({ chatId: 'abcdefgh-3', kind: 'group', title: '', keys: [...keys(1, [ann, ben]), { did: ben, wrappedKey: 'again' }] })).rejects.toThrow('Each person appears once.');
		await expect(call({ chatId: 'abcdefgh-4', kind: 'group', title: '', keys: [{ did: ann, wrappedKey: 'k' }, { did: ben, wrappedKey: '' }] })).rejects.toThrow(
			'Every person needs a sealed key.'
		);
		await expect(call({ chatId: 'abcdefgh-5', kind: 'group', title: '', keys: [{ did: ann, wrappedKey: 'k'.repeat(513) }, { did: ben, wrappedKey: 'k' }] })).rejects.toThrow(
			'A sealed key is too long.'
		);
		await expect(call({ chatId: 'abcdefgh-6', kind: 'group', title: '', keys: keys(1, [ann]) })).rejects.toThrow('A group chat needs at least one other person.');
		await expect(call({ chatId: 'abcdefgh-7', kind: 'group', title: '', keys: [...keys(1, [ann]), { did: 'did:plc:nobody', wrappedKey: 'k' }] })).rejects.toThrow(
			'not set up encrypted chat'
		);
		// A chat starts keyed at epoch 1, with its creation as its last activity.
		await call({ chatId: 'abcdefgh-8', kind: 'group', title: 'enc', keys: keys(1, [ann, ben]) });
		const [row] = await t.sql`SELECT key_epoch, keyed_epoch, last_message_at, created_at FROM social_chats WHERE id = 'abcdefgh-8'`;
		expect(row).toMatchObject({ keyEpoch: 1, keyedEpoch: 1 });
		expect(row!.lastMessageAt).toBe(row!.createdAt);
	});

	test('send_chat_message: the order of checks, sizes, and the sender has read what they sent', async () => {
		const chatId = 'sendcheck-1';
		await s.hub.call(ann, 'create_chat', { chatId, kind: 'group', title: '', keys: keys(1, [ann, ben]) });
		const send = (a: Partial<{ epoch: number; nonce: string; ciphertext: string; clientId: string }>, who = ann) =>
			s.hub.call(who, 'send_chat_message', { chatId, epoch: 1, nonce: 'n', ciphertext: 'c', clientId: '', ...a });
		await expect(send({ ciphertext: '' })).rejects.toThrow('The message is empty.');
		await expect(send({ nonce: 'n'.repeat(65) })).rejects.toThrow('The nonce is too long.');
		await expect(send({ ciphertext: 'c'.repeat(65_537) })).rejects.toThrow('The message is too long.');
		await expect(send({ clientId: 'c'.repeat(65) })).rejects.toThrow('The client ID is too long.');
		await send({ clientId: 'retry-1' });
		expect((await member(chatId, ann))!.lastReadSeq).toBe(1);
		// The epoch is checked before the retry is recognised: a retry under an old epoch is refused.
		await s.hub.call(ann, 'rekey_chat', { chatId, newEpoch: 2, title: '', keys: keys(2, [ann, ben]) });
		await expect(send({ clientId: 'retry-1' })).rejects.toThrow('StaleEpoch');
		await send({ epoch: 2, clientId: 'retry-1' }); // the same clientId lands once, under the new epoch too
		expect(await t.sql`SELECT seq FROM social_chat_messages WHERE chat_id = ${chatId}`).toHaveLength(1);
		await expect(s.hub.call(ann, 'send_chat_message', { chatId: 'no-such-chat', epoch: 1, nonce: 'n', ciphertext: 'c', clientId: '' })).rejects.toThrow(
			'You are not in this chat.'
		);
	});

	test('read markers and mute need membership; delete needs the sender to still be in the chat', async () => {
		const chatId = 'markers-1';
		await s.hub.call(ann, 'create_chat', { chatId, kind: 'group', title: '', keys: keys(1, [ann, ben, cat]) });
		await s.hub.call(cat, 'send_chat_message', { chatId, epoch: 1, nonce: 'n', ciphertext: 'c', clientId: '' });
		await expect(s.hub.call(dan, 'mark_chat_read', { chatId, seq: 1 })).rejects.toThrow('You are not in this chat.');
		await expect(s.hub.call(dan, 'set_chat_muted', { chatId, muted: true })).rejects.toThrow('You are not in this chat.');
		await s.hub.call(ann, 'remove_chat_member', { chatId, memberDid: cat, newEpoch: 2, title: '', keys: keys(2, [ann, ben]) });
		await expect(s.hub.call(cat, 'delete_chat_message', { chatId, seq: 1 })).rejects.toThrow('You are not in this chat.');
		await expect(s.hub.call(ann, 'delete_chat_message', { chatId, seq: 9 })).rejects.toThrow('only your own');
		await expect(s.hub.call(ann, 'add_chat_members', { chatId, newEpoch: 3, title: '', keys: keys(3, [ann, ben]) })).rejects.toThrow('Name at least one person to add.');
		await expect(s.hub.call(ann, 'add_chat_members', { chatId, newEpoch: 3, title: '', keys: keys(3, [ann, cat]) })).rejects.toThrow(
			'Seal the new key to everyone already in the chat.'
		);
		await expect(s.hub.call(ben, 'add_chat_members', { chatId, newEpoch: 3, title: '', keys: keys(3, [ann, ben, cat]) })).rejects.toThrow('Only the owner or an admin');
		await expect(s.hub.call(ann, 'add_chat_members', { chatId: 'markers-x', newEpoch: 3, title: '', keys: [] })).rejects.toThrow('You are not in this chat.');
		const dm = dmChatId(ann, dan);
		await s.hub.call(ann, 'create_chat', { chatId: dm, kind: 'dm', title: '', keys: keys(1, [ann, dan]) });
		await expect(s.hub.call(ann, 'rename_chat', { chatId: dm, title: 'x' })).rejects.toThrow('Only group chats can do this.');
	});

	test('someone not in a chat gets one answer, whether the chat exists or not, and spends nothing', async () => {
		// A direct message's ID is worked out from two public DIDs, so any difference here would tell a
		// stranger whether two people talk.
		const talking = dmChatId(ben, cat);
		await s.hub.call(ben, 'create_chat', { chatId: talking, kind: 'dm', title: '', keys: keys(1, [ben, cat]) });
		const silent = dmChatId(ben, dan);
		const answer = (did: string, call: Parameters<typeof s.hub.call>[1], args: object) =>
			s.hub.call(did, call, args as never).then(
				() => 'done',
				(e: Error & { code?: string }) => `${e.code ?? ''}: ${e.message}`
			);
		const probes: [Parameters<typeof s.hub.call>[1], (chatId: string) => object][] = [
			['create_chat', (chatId) => ({ chatId, kind: 'dm', title: '', keys: [] })],
			['create_chat', (chatId) => ({ chatId, kind: 'dm', title: '', keys: keys(1, [dan, ann]) })],
			['send_chat_message', (chatId) => ({ chatId, epoch: 1, nonce: 'n', ciphertext: 'c', clientId: '' })],
			['delete_chat_message', (chatId) => ({ chatId, seq: 1 })],
			['add_chat_members', (chatId) => ({ chatId, newEpoch: 2, title: '', keys: keys(2, [ben, cat, dan]) })],
			['remove_chat_member', (chatId) => ({ chatId, memberDid: cat, newEpoch: 2, title: '', keys: keys(2, [ben]) })],
			['leave_chat', (chatId) => ({ chatId })],
			['rekey_chat', (chatId) => ({ chatId, newEpoch: 2, title: '', keys: keys(2, [ben, cat]) })],
			['rename_chat', (chatId) => ({ chatId, title: 'x' })],
			['set_chat_member_role', (chatId) => ({ chatId, memberDid: cat, role: 'admin' })],
			['mark_chat_read', (chatId) => ({ chatId, seq: 1 })],
			['set_chat_muted', (chatId) => ({ chatId, muted: true })]
		];
		const spent = async () => (await t.sql`SELECT chats, people FROM social_chat_quota WHERE did = ${ann}`)[0] ?? null;
		const before = await spent();
		for (const [call, args] of probes) {
			const there = await answer(ann, call, args(talking));
			expect(there).not.toBe('done');
			expect(await answer(ann, call, args(silent))).toBe(there);
		}
		expect(await spent()).toEqual(before);
	});

	test('only an owner or admin sets the title; an ordinary member supplying a key leaves it as it was', async () => {
		const chatId = 'titled-1';
		await s.hub.call(ann, 'create_chat', { chatId, kind: 'group', title: 'name@1', keys: keys(1, [ann, ben, cat]) });
		const chat = async () => (await t.sql`SELECT title, key_epoch, keyed_epoch, title_epoch FROM social_chats WHERE id = ${chatId}`)[0]!;
		await s.hub.call(cat, 'leave_chat', { chatId });
		expect(await chat()).toMatchObject({ title: 'name@1', keyEpoch: 2, keyedEpoch: 1, titleEpoch: 1 });
		await s.hub.call(ben, 'rekey_chat', { chatId, newEpoch: 3, title: 'junk', keys: keys(3, [ann, ben]) });
		expect(await chat()).toMatchObject({ title: 'name@1', keyEpoch: 3, keyedEpoch: 3, titleEpoch: 1 });
		await s.hub.call(ann, 'rekey_chat', { chatId, newEpoch: 4, title: 'name@4', keys: keys(4, [ann, ben]) });
		expect(await chat()).toMatchObject({ title: 'name@4', keyEpoch: 4, titleEpoch: 0 });
		await s.hub.call(ben, 'rekey_chat', { chatId, newEpoch: 5, title: 'junk', keys: keys(5, [ann, ben]) });
		expect(await chat()).toMatchObject({ title: 'name@4', titleEpoch: 4 });
		await s.hub.call(ann, 'rename_chat', { chatId, title: 'name@5' });
		expect(await chat()).toMatchObject({ title: 'name@5', titleEpoch: 0 });
	});

	test('mark_notifications_read and mark_channel_read', async () => {
		await write(t.sql, s.hub, async (tx) => {
			await tx`INSERT INTO social_groups (did, visibility) VALUES ('did:plc:g-marks', 'private')`;
			await tx`INSERT INTO social_roles (group_did, role_id, powers) VALUES ('did:plc:g-marks', 'mods', '["moderate"]')`;
			await tx`INSERT INTO social_memberships (group_did, member_did, roles) VALUES ('did:plc:g-marks', ${ann}, '[]'), ('did:plc:g-marks', ${ben}, '["mods"]')`;
			await tx`INSERT INTO social_channels (id, group_did, read_roles, message_seq) VALUES ('ch-open', 'did:plc:g-marks', '[]', 7), ('ch-mods', 'did:plc:g-marks', '["mods"]', 3)`;
		});
		await s.hub.call(ann, 'mark_channel_read', { channelId: 'ch-open', seq: 100 });
		const mark = async (did: string, ch: string) => (await t.sql`SELECT last_read_seq FROM social_channel_reads WHERE channel_id = ${ch} AND member_did = ${did}`)[0]?.lastReadSeq;
		expect(await mark(ann, 'ch-open')).toBe(7); // clamped to the newest message
		await s.hub.call(ann, 'mark_channel_read', { channelId: 'ch-open', seq: 2 });
		expect(await mark(ann, 'ch-open')).toBe(7); // never back
		await expect(s.hub.call(ann, 'mark_channel_read', { channelId: 'ch-mods', seq: 1 })).rejects.toThrow('You cannot read this channel.');
		await expect(s.hub.call(cat, 'mark_channel_read', { channelId: 'ch-open', seq: 1 })).rejects.toThrow('You cannot read this channel.');
		await expect(s.hub.call(ann, 'mark_channel_read', { channelId: 'nope', seq: 1 })).rejects.toThrow('You cannot read this channel.');
		await s.hub.call(ben, 'mark_channel_read', { channelId: 'ch-mods', seq: 1 });
		expect(await mark(ben, 'ch-mods')).toBe(1);

		const rows = await t.sql<{ id: string }[]>`
			INSERT INTO social_notifications (recipient_did, kind, created_at) VALUES (${cat}, 'mention', 1), (${cat}, 'mention', 2), (${cat}, 'mention', 3), (${dan}, 'mention', 4)
			RETURNING id`;
		const ids = rows.map((r) => BigInt(r.id));
		const c = s.client(cat);
		await c.call('mark_notifications_read', { upToId: ids[1]! });
		const read = await t.sql<{ id: string; readAt: number }[]>`SELECT id, read_at FROM social_notifications WHERE recipient_did IN (${cat}, ${dan}) AND kind = 'mention' ORDER BY id`;
		expect(read.map((r) => r.readAt > 0)).toEqual([true, true, false, false]);
		// Larger than any bigint column holds: reads as "all of them".
		await c.call('mark_notifications_read', { upToId: 2n ** 64n - 1n });
		const after = await t.sql<{ readAt: number }[]>`SELECT read_at FROM social_notifications WHERE recipient_did = ${cat}`;
		expect(after.every((r) => r.readAt > 0)).toBe(true);
		c.close();
	});

	test('a seq the contract allows but an integer column cannot hold is refused like any other', async () => {
		const a = s.client(ann);
		// u32 allows it; Postgres would refuse it as a value, which must not reach the caller as a 500.
		await expect(a.call('delete_chat_message', { chatId: 'chat-no-such', seq: 3_000_000_000 })).rejects.toThrow('You are not in this chat.');
		await a.call('create_chat', { chatId: 'chat-big-seq', kind: 'group', title: '', keys: keys(1, [ann, ben]) });
		await expect(a.call('delete_chat_message', { chatId: 'chat-big-seq', seq: 3_000_000_000 })).rejects.toThrow('You can delete only your own messages.');
		a.close();
	});

	test('arguments of the wrong shape are refused before any query; unknown calls too', async () => {
		const post = (body: unknown) =>
			fetch(`${s.url}/api/realtime/call`, { method: 'POST', headers: { 'x-test-did': ann, 'x-test-session': 's', 'content-type': 'application/json' }, body: JSON.stringify(body) });
		const cases: [unknown, string][] = [
			[{ reducer: 'drop_tables', args: {} }, 'There is no such action.'],
			[{ reducer: 'mark_chat_read', args: { chatId: 'x', seq: -1 } }, 'seq must be a whole number.'],
			[{ reducer: 'mark_chat_read', args: { chatId: 'x', seq: 1.5 } }, 'seq must be a whole number.'],
			[{ reducer: 'mark_chat_read', args: { chatId: 'x\u0000y', seq: 1 } }, 'not allowed'],
			[{ reducer: 'set_chat_muted', args: { chatId: 'x', muted: 'yes' } }, 'muted must be true or false.'],
			[{ reducer: 'mark_notifications_read', args: { upToId: 5 } }, 'upToId must be a notification ID.'],
			[{ reducer: 'create_chat', args: { chatId: 'abcdefgh', kind: 'group', title: '', keys: 'nope' } }, 'keys must be a list.'],
			[{ reducer: 'create_chat', args: [] }, 'The arguments must be an object.']
		];
		for (const [body, message] of cases) {
			const res = await post(body);
			expect(res.status).toBe(400);
			expect(((await res.json()) as { message: string }).message).toContain(message);
		}
		const unauth = await fetch(`${s.url}/api/realtime/call`, { method: 'POST', body: '{}' });
		expect(unauth.status).toBe(401);
	});
});

describe('concurrency', () => {
	test('two add_chat_members at the same newEpoch: exactly one succeeds', async () => {
		const chatId = 'race-add-1';
		await s.hub.call(ann, 'create_chat', { chatId, kind: 'group', title: '', keys: keys(1, [ann, ben]) });
		await s.hub.call(ann, 'set_chat_member_role', { chatId, memberDid: ben, role: 'admin' });
		const results = await Promise.allSettled([
			s.hub.call(ann, 'add_chat_members', { chatId, newEpoch: 2, title: '', keys: keys(2, [ann, ben, cat]) }),
			s.hub.call(ben, 'add_chat_members', { chatId, newEpoch: 2, title: '', keys: keys(2, [ann, ben, dan]) })
		]);
		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
		expect(String(failed.reason.message)).toContain('StaleEpoch');
		const keyRows = await t.sql`SELECT recipient_did FROM social_chat_keys WHERE chat_id = ${chatId} AND epoch = 2`;
		expect(keyRows).toHaveLength(3);
	});

	test('many sends at once get consecutive sequence numbers; a retried clientId stores one message', async () => {
		const chatId = 'race-send-1';
		await s.hub.call(ann, 'create_chat', { chatId, kind: 'group', title: '', keys: keys(1, [ann, ben]) });
		const sends = Array.from({ length: 20 }, (_, i) =>
			s.hub.call(i % 2 ? ann : ben, 'send_chat_message', { chatId, epoch: 1, nonce: 'n', ciphertext: `c${i}`, clientId: `cid-${i}` })
		);
		const retries = Array.from({ length: 5 }, () => s.hub.call(ann, 'send_chat_message', { chatId, epoch: 1, nonce: 'n', ciphertext: 'dup', clientId: 'same' }));
		await Promise.all([...sends, ...retries]);
		const rows = await t.sql<{ seq: number }[]>`SELECT seq FROM social_chat_messages WHERE chat_id = ${chatId} ORDER BY seq`;
		expect(rows.map((r) => r.seq)).toEqual(Array.from({ length: 21 }, (_, i) => i + 1));
		const [chat] = await t.sql`SELECT message_seq FROM social_chats WHERE id = ${chatId}`;
		expect(chat!.messageSeq).toBe(21);
	});

	test('two people starting the same DM at once: one chat, and the other told it already exists', async () => {
		const dm = dmChatId(cat, dan);
		const results = await Promise.allSettled([
			s.hub.call(cat, 'create_chat', { chatId: dm, kind: 'dm', title: '', keys: keys(1, [cat, dan]) }),
			s.hub.call(dan, 'create_chat', { chatId: dm, kind: 'dm', title: '', keys: keys(1, [dan, cat]) })
		]);
		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		expect(String((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.message)).toContain('already exists');
	});

	test('mark_channel_read never leaves a marker for someone removed from the group while it ran', async () => {
		const g = 'did:plc:g-race-read';
		await write(t.sql, s.hub, async (tx) => {
			await tx`INSERT INTO social_groups (did, visibility) VALUES (${g}, 'private')`;
			await tx`INSERT INTO social_memberships (group_did, member_did, roles) VALUES (${g}, ${dan}, '[]')`;
			await tx`INSERT INTO social_channels (id, group_did, read_roles, message_seq) VALUES ('ch-race', ${g}, '[]', 3)`;
		});
		// A transaction holding an uncommitted marker row makes the call wait between its check and
		// its write, so a removal is sure to land in that gap (in production the gap is shorter).
		let release!: () => void;
		const released = new Promise<void>((resolve) => (release = resolve));
		let holding!: () => void;
		const held = new Promise<void>((resolve) => (holding = resolve));
		const blocker = t.sql
			.begin(async (tx) => {
				await tx`INSERT INTO social_channel_reads (channel_id, member_did, last_read_seq) VALUES ('ch-race', ${dan}, 0)`;
				holding();
				await released;
				throw new Error('rolled back on purpose');
			})
			.catch(() => undefined);
		await held;
		const marking = s.hub.call(dan, 'mark_channel_read', { channelId: 'ch-race', seq: 3 });
		await untilWaiting(1);
		// Dan is removed from the group the way the index does it (it deletes his markers too).
		const removing = withChanges(wide, noopSink, (tx, changes) => createWrites({ now: Date.now }).deleteMembership(tx, changes, g, dan));
		await untilWaiting(2).catch(() => undefined); // waits on the call, once the call holds his membership
		release();
		await blocker;
		const outcomes = await Promise.allSettled([marking, removing]);
		expect(outcomes[1]!.status).toBe('fulfilled');
		expect(await t.sql`SELECT 1 AS x FROM social_memberships WHERE group_did = ${g} AND member_did = ${dan}`).toHaveLength(0);
		expect(await t.sql`SELECT last_read_seq FROM social_channel_reads WHERE channel_id = 'ch-race' AND member_did = ${dan}`).toHaveLength(0);
	});

	test('a call Postgres aborts to break a deadlock runs again', async () => {
		const g = 'did:plc:g-deadlock';
		await write(t.sql, s.hub, async (tx) => {
			await tx`INSERT INTO social_groups (did, visibility) VALUES (${g}, 'private')`;
			await tx`INSERT INTO social_memberships (group_did, member_did, roles) VALUES (${g}, ${cat}, '[]')`;
			await tx`INSERT INTO social_channels (id, group_did, read_roles, message_seq) VALUES ('ch-deadlock', ${g}, '[]', 2)`;
		});
		// Another writer takes the channel, then the membership: the reverse of mark_channel_read.
		let go!: () => void;
		const going = new Promise<void>((resolve) => (go = resolve));
		let holding!: () => void;
		const held = new Promise<void>((resolve) => (holding = resolve));
		const other = t.sql.begin(async (tx) => {
			// Postgres aborts whichever looks for the deadlock first. This one never gets to look.
			await tx`SET LOCAL deadlock_timeout = '10s'`;
			await tx`SELECT 1 FROM social_channels WHERE id = 'ch-deadlock' FOR UPDATE`;
			holding();
			await going;
			await tx`UPDATE social_memberships SET confirmed = confirmed WHERE group_did = ${g} AND member_did = ${cat}`;
		});
		await held;
		const marking = s.hub.call(cat, 'mark_channel_read', { channelId: 'ch-deadlock', seq: 2 });
		await untilWaiting(1);
		go();
		await other;
		await marking;
		expect((await t.sql`SELECT last_read_seq FROM social_channel_reads WHERE channel_id = 'ch-deadlock' AND member_did = ${cat}`)[0]?.lastReadSeq).toBe(2);
	}, 15_000);
});

describe('the daily sweep', () => {
	test('drops send records and quotas older than a day, keeps the rest', async () => {
		const now = Date.now();
		const day = 24 * 60 * 60 * 1000;
		await t.sql`INSERT INTO social_chats (id) VALUES ('sweep-chat-1')`;
		await t.sql`INSERT INTO social_chat_sends (chat_id, sender_did, client_id, seq, at) VALUES
			('sweep-chat-1', 'x', 'old', 1, ${now - day - 1}), ('sweep-chat-1', 'x', 'new', 2, ${now - 1000})`;
		await t.sql`INSERT INTO social_chat_quota (did, window_start, chats, people) VALUES ('did:plc:sweep-old', ${now - day - 1}, 1, 1), ('did:plc:sweep-new', ${now}, 1, 1)`;
		const swept = await sweepChatBookkeeping(t.sql, now);
		expect(swept.sends).toBeGreaterThanOrEqual(1);
		expect((await t.sql`SELECT client_id FROM social_chat_sends WHERE chat_id = 'sweep-chat-1'`).map((r) => r.clientId)).toEqual(['new']);
		expect(await t.sql`SELECT 1 FROM social_chat_quota WHERE did = 'did:plc:sweep-old'`).toHaveLength(0);
		expect(await t.sql`SELECT 1 FROM social_chat_quota WHERE did = 'did:plc:sweep-new'`).toHaveLength(1);
	});

	test('runs on its timer and stops with the hub', async () => {
		const other = serveHub(wide, { sweepEveryMs: 20 });
		const old = Date.now() - 2 * 24 * 60 * 60 * 1000;
		await t.sql`INSERT INTO social_chat_quota (did, window_start) VALUES ('did:plc:sweep-timer', ${old})`;
		await until(async () => (await t.sql`SELECT 1 FROM social_chat_quota WHERE did = 'did:plc:sweep-timer'`).length, (n) => n === 0, 'the timed sweep');
		await other.stop();
		await t.sql`INSERT INTO social_chat_quota (did, window_start) VALUES ('did:plc:sweep-stopped', ${old})`;
		await new Promise((r) => setTimeout(r, 80));
		expect(await t.sql`SELECT 1 FROM social_chat_quota WHERE did = 'did:plc:sweep-stopped'`).toHaveLength(1);
		await t.sql`DELETE FROM social_chat_quota WHERE did = 'did:plc:sweep-stopped'`;
	});
});
