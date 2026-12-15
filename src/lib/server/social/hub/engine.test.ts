/**
 * The encrypted-chat engine of `@dogpark/client` against the real hub: people on their own
 * devices with real keys from `@dogpark/crypto`, their realtime connections over a real
 * socket to the hub on Postgres. The few API routes the engine needs besides the hub (`GET
 * /api/me`, publishing a public key, the key backup) are answered here from the same database,
 * as the API would. Covers: a DM, a group chat, adding someone, someone leaving and the chat being
 * re-keyed by whoever remains, someone removed, and every message decrypted where it should be.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createChatCrypto, createSocialClient, waitFor, type ChatMessageView, type SocialClient } from '@dogpark/client';
import { createFakePlatform, type FakeHttpHandler, type FakePlatform } from '@dogpark/client/testing';
import type { KeyBackup, MeResponse } from '@dogpark/shared';
import type postgres from 'postgres';
import { createSql } from '../../db/client.ts';
import { createTestDb, type TestDb } from '../../db/testing.ts';
import { addUser, serveHub, write, type HubServer } from './testing.ts';

const ALICE = 'did:plc:alice';
const BOB = 'did:plc:bob';
const CAROL = 'did:plc:carol';
const DAVE = 'did:plc:dave';
const PASS = 'correct horse battery staple';
const API = 'https://dogpark.test';

let t: TestDb;
let db: postgres.Sql;
let s: HubServer;
const backups = new Map<string, KeyBackup>();

/** The API routes the chat engine uses, answered from the hub's database. */
const handler: FakeHttpHandler = async (request) => {
	const did = request.cookie;
	if (!did) return { status: 401, body: { error: 'AuthRequired', message: 'Please sign in again.' } };
	const key = `${request.method} ${request.path}`;
	if (key === 'GET /api/me') {
		const [u] = await db<{ handle: string; displayName: string; e2eePublicKey: string }[]>`
			SELECT handle, display_name, e2ee_public_key FROM social_users WHERE did = ${did}`;
		if (!u) return { status: 401, body: { error: 'AuthRequired', message: 'Please sign in again.' } };
		const me: MeResponse = {
			did,
			handle: u.handle,
			displayName: u.displayName,
			avatarUrl: '',
			bio: '',
			location: null,
			onboarded: true,
			e2ee: { publicKey: u.e2eePublicKey || null, hasBackup: backups.has(did) },
			map: { tileUrl: '/map/tiles/{z}/{x}/{y}.png', attribution: '© OpenStreetMap contributors', maxZoom: 19 }
		};
		return { body: me };
	}
	if (key === 'PUT /api/me/e2ee') {
		const body = request.json as { publicKey: string; keyBackup: KeyBackup };
		backups.set(did, body.keyBackup);
		await write(db, s.hub, async (tx, changes) => {
			await tx`UPDATE social_users SET e2ee_public_key = ${body.publicKey} WHERE did = ${did}`;
			changes.touch({ table: 'user', did });
		});
		return { body: { ok: true } };
	}
	if (key === 'GET /api/me/e2ee/backup') return { body: { keyBackup: backups.get(did) ?? null } };
	return { status: 404, body: { error: 'NotFound', message: `No test route for ${key}` } };
};

interface Device {
	did: string;
	social: SocialClient;
	platform: FakePlatform;
}

async function device(did: string): Promise<Device> {
	const platform = createFakePlatform({ handler });
	platform.cookie = did;
	const social = createSocialClient({
		platform,
		apiBaseUrl: API,
		crypto: createChatCrypto({ scrypt: { n: 2 ** 15, r: 8, p: 1 } }),
		connectRealtime: () => s.client(did, `${did}-${crypto.randomUUID()}`)
	});
	await social.init();
	const state = await waitFor(social.e2ee.state, (x) => x.status !== 'loading', 5000);
	if (state.status === 'needsSetup') await social.e2ee.setup(PASS);
	await waitFor(social.e2ee.state, (x) => x.status === 'ready', 5000);
	return { did, social, platform };
}

function texts(messages: ChatMessageView[]): string[] {
	return messages.map((m) => (m.body.kind === 'message' ? m.body.payload.text : m.body.kind === 'deleted' || m.body.kind === 'pending' ? `(${m.body.kind})` : `(${m.body.reason})`));
}

async function messagesOf(d: Device, chatId: string, ok: (m: ChatMessageView[]) => boolean): Promise<string[]> {
	const settled = (m: ChatMessageView[]) => m.every((x) => x.body.kind !== 'pending' && x.sender.known);
	const state = await waitFor(d.social.chats.messages(chatId).messages, (x) => x.status === 'ready' && settled(x.data.messages) && ok(x.data.messages), 8000);
	return texts(state.data.messages);
}

async function chatOf(d: Device, chatId: string, ok: (c: { keyEpoch: number; titleStatus: string; title: string | null; members: { person: { did: string } }[] }) => boolean) {
	const state = await waitFor(d.social.chats.chats, (l) => l.status === 'ready' && l.data.some((c) => c.id === chatId && ok(c as never)), 8000);
	return state.data.find((c) => c.id === chatId)!;
}

let alice: Device, bob: Device, carol: Device, dave: Device;

beforeAll(async () => {
	t = await createTestDb('social_hub_engine');
	db = createSql(t.url, { max: 8 });
	s = serveHub(db);
	for (const [did, name] of [
		[ALICE, 'Alice'],
		[BOB, 'Bob'],
		[CAROL, 'Carol'],
		[DAVE, 'Dave']
	] as const) {
		await addUser(db, s.hub, did, '');
		await db`UPDATE social_users SET display_name = ${name} WHERE did = ${did}`;
	}
	[alice, bob, carol, dave] = await Promise.all([ALICE, BOB, CAROL, DAVE].map(device)) as [Device, Device, Device, Device];
}, 60_000);

afterAll(async () => {
	// Closes every realtime client the devices opened.
	await s?.stop();
	await db?.end({ timeout: 2 });
	await t?.drop();
});

describe('the chat engine on the real hub', () => {
	test('a DM: created once, sent, received and decrypted both ways', async () => {
		const chatId = await alice.social.chats.openDm(BOB);
		expect(await bob.social.chats.openDm(ALICE)).toBe(chatId);
		await alice.social.chats.send(chatId, { text: 'meet at the park?' });
		expect(await messagesOf(bob, chatId, (m) => m.length === 1)).toEqual(['meet at the park?']);
		await bob.social.chats.send(chatId, { text: 'yes, at noon' });
		expect(await messagesOf(alice, chatId, (m) => m.length === 2)).toEqual(['meet at the park?', 'yes, at noon']);
		// The server only ever held ciphertext.
		const stored = await db<{ ciphertext: string }[]>`SELECT ciphertext FROM social_chat_messages WHERE chat_id = ${chatId}`;
		expect(stored).toHaveLength(2);
		for (const row of stored) expect(row.ciphertext).not.toContain('park');
	}, 30_000);

	test('a group: add someone who cannot read before they joined, one leaves and the chat is re-keyed, one is removed', async () => {
		const chatId = await alice.social.chats.createGroup('Morning walkers', [BOB]);
		await alice.social.chats.send(chatId, { text: 'before carol' });
		expect(await messagesOf(bob, chatId, (m) => m.length === 1)).toEqual(['before carol']);

		await alice.social.chats.addMembers(chatId, [CAROL]);
		await alice.social.chats.send(chatId, { text: 'after carol joined' });
		// The hub never even hands Carol the earlier message.
		expect(await messagesOf(carol, chatId, (m) => m.length === 1)).toEqual(['after carol joined']);
		expect((await chatOf(carol, chatId, (c) => c.titleStatus === 'ok')).title).toBe('Morning walkers');
		expect(await messagesOf(bob, chatId, (m) => m.length === 2)).toEqual(['before carol', 'after carol joined']);
		const carolKeys = await db<{ recipientDid: string; epoch: number }[]>`
			SELECT recipient_did, epoch FROM social_chat_keys WHERE chat_id = ${chatId} ORDER BY epoch, recipient_did`;
		expect(carolKeys.map((k) => `${k.epoch}:${k.recipientDid}`)).toEqual([`1:${ALICE}`, `1:${BOB}`, `2:${ALICE}`, `2:${BOB}`, `2:${CAROL}`]);

		// Bob leaves: the chat waits at epoch 3 with no key, and whoever remains supplies one.
		await bob.social.chats.leave(chatId);
		await carol.social.chats.send(chatId, { text: 'after bob left' });
		const [chat] = await db<{ keyEpoch: number; keyedEpoch: number }[]>`SELECT key_epoch, keyed_epoch FROM social_chats WHERE id = ${chatId}`;
		expect(chat!.keyEpoch).toBeGreaterThanOrEqual(4);
		expect(chat!.keyedEpoch).toBe(chat!.keyEpoch);
		const bobKeys = await db`SELECT 1 FROM social_chat_keys WHERE chat_id = ${chatId} AND recipient_did = ${BOB}`;
		expect(bobKeys).toHaveLength(0);
		expect(await messagesOf(alice, chatId, (m) => m.length === 3)).toEqual(['before carol', 'after carol joined', 'after bob left']);

		// Dave joins, Carol is removed; Dave reads on, Carol's view of the chat is gone.
		await alice.social.chats.addMembers(chatId, [DAVE]);
		await alice.social.chats.removeMember(chatId, CAROL);
		await alice.social.chats.send(chatId, { text: 'hello dave' });
		expect(await messagesOf(dave, chatId, (m) => m.length === 1)).toEqual(['hello dave']);
		await dave.social.chats.send(chatId, { text: 'hi all' });
		expect(await messagesOf(alice, chatId, (m) => m.length === 5)).toEqual(['before carol', 'after carol joined', 'after bob left', 'hello dave', 'hi all']);
		await waitFor(carol.social.chats.chats, (l) => l.status === 'ready' && !l.data.some((c) => c.id === chatId), 8000);
		const final = await chatOf(alice, chatId, (c) => c.titleStatus === 'ok' && c.members.length === 2);
		expect(final.members.map((m) => m.person.did).sort()).toEqual([ALICE, DAVE]);
		expect(final.title).toBe('Morning walkers');
	}, 60_000);
});
