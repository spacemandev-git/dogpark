/**
 * The encrypted-chat engine end to end, between simulated people on their own devices, with the
 * real `@dogpark/crypto` behind the adapter and the in-memory module enforcing the epoch rule.
 */

import { describe, expect, test } from 'bun:test';
import type { Readable } from 'svelte/store';
import type { ClientReducers } from '@dogpark/index';
import type { ChatCrypto, Identity, PublicIdentity } from './crypto.ts';
import { createChatCrypto } from './crypto-adapter.ts';
import type { ChatMessageView, ChatSummary } from './engine.ts';
import { ChatError, type E2eeState } from './keys.ts';
import { FakeBackend, type FakePerson } from '../testing/fake-backend.ts';
import { fakeFile } from '../testing/fake-platform.ts';
import { waitFor } from '../live.ts';

const ALICE = 'did:plc:alice';
const BOB = 'did:plc:bob';
const CAROL = 'did:plc:carol';
const DAVE = 'did:plc:dave';
/** An account the server made for itself. */
const MALLORY = 'did:plc:mallory';
const PASS = 'correct horse battery staple';

/** The real crypto and the real key backup, at the lowest scrypt cost its format accepts. */
const withRealBackup = () => createChatCrypto({ scrypt: { n: 2 ** 15, r: 8, p: 1 } });
/**
 * The real crypto with a key backup that hides nothing. scrypt is slow on purpose, every person
 * here sets up a key, and only "key lifecycle" is about backups.
 */
const crypto = (): ChatCrypto => ({
  ...createChatCrypto(),
  createBackup: async (secretKey, passphrase) => ({ v: 1, kdf: 'scrypt', n: 0, r: 0, p: 0, salt: passphrase, nonce: '', ciphertext: secretKey }),
  restoreBackup: async (backup) => backup.ciphertext,
});
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/** Keeps a store subscribed and answers its latest value. */
function watch<T>(store: Readable<T>): { get: () => T; off: () => void } {
  let value!: T;
  const off = store.subscribe((v) => (value = v));
  return { get: () => value, off };
}

/**
 * Alice and Bob, and Carol and Dave when `people` says so, each signed in with a key.
 */
async function setUp(options: { leak?: boolean; people?: 2 | 3 | 4 } = {}) {
  const backend = new FakeBackend({ leakChatMessages: !!options.leak });
  backend.addUser(ALICE, 'alice.test', 'Alice');
  backend.addUser(BOB, 'bob.test', 'Bob');
  backend.addUser(CAROL, 'carol.test', 'Carol');
  backend.addUser(DAVE, 'dave.test', 'Dave');
  const people: Record<string, FakePerson> = {};
  for (const did of [ALICE, BOB, CAROL, DAVE].slice(0, options.people ?? 2)) {
    const p = backend.person(did, crypto());
    await p.social.init();
    await waitFor(p.social.e2ee.state, (s) => s.status !== 'loading');
    await p.social.e2ee.setup(PASS);
    await waitFor(p.social.e2ee.state, (s) => s.status === 'ready');
    people[did] = p;
  }
  return { backend, alice: people[ALICE]!, bob: people[BOB]!, carol: people[CAROL]!, dave: people[DAVE]! };
}

async function messagesOf(person: FakePerson, chatId: string, test: (m: ChatMessageView[]) => boolean = () => true): Promise<ChatMessageView[]> {
  const { messages } = person.social.chats.messages(chatId);
  const settled = (m: ChatMessageView[]) => m.every((x) => x.body.kind !== 'pending' && x.sender.known);
  const state = await waitFor(messages, (s) => s.status === 'ready' && settled(s.data.messages) && test(s.data.messages), 3000);
  return state.data.messages;
}

function texts(messages: ChatMessageView[]): string[] {
  return messages.map((m) => (m.body.kind === 'message' ? m.body.payload.text : m.body.kind === 'deleted' || m.body.kind === 'pending' ? `(${m.body.kind})` : `(${m.body.reason})`));
}

async function chatOf(person: FakePerson, chatId: string, test: (c: ChatSummary) => boolean = () => true): Promise<ChatSummary> {
  const settled = (c: ChatSummary) => c.members.every((m) => m.person.known);
  const s = await waitFor(person.social.chats.chats, (l) => l.status === 'ready' && l.data.some((c) => c.id === chatId && settled(c) && test(c)), 3000);
  return s.data.find((c) => c.id === chatId)!;
}

/** A person's identity key, as their device holds it. */
function identityOf(person: FakePerson): Identity {
  return { did: person.did, secretKey: person.platform.secureData.get(`dogpark.e2ee.${person.did}`)! };
}

function published(backend: FakeBackend, did: string): PublicIdentity {
  return { did, publicKey: backend.server.tables.user.find((u) => u.did === did)!.e2eePublicKey };
}

/** The server gives itself an account with a key, as it can whenever it likes. */
function addMallory(backend: FakeBackend): Identity {
  const made = crypto().generateIdentity();
  backend.server.write((t) => {
    t.user.push({ did: MALLORY, handle: 'mallory.test', displayName: 'Mallory', avatarUrl: '', bio: '', e2eePublicKey: made.publicKey, createdAt: 1, updatedAt: 1 });
  });
  return { did: MALLORY, secretKey: made.secretKey };
}

async function until(test: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400 && !test(); i++) await new Promise<void>((r) => setTimeout(r, 10));
  if (!test()) throw new Error(`Timed out waiting for ${what}.`);
}

describe('key lifecycle', () => {
  test('setup, a new device that is locked, wrong and right passphrase, passphrase change', async () => {
    const backend = new FakeBackend();
    backend.addUser(ALICE, 'alice.test', 'Alice');
    const phone = backend.person(ALICE, withRealBackup());
    await phone.social.init();
    expect((await waitFor(phone.social.e2ee.state, (s) => s.status !== 'loading')).status).toBe('needsSetup');
    await expect(phone.social.e2ee.setup('short')).rejects.toMatchObject({ code: 'weakPassphrase' });
    await phone.social.e2ee.setup(PASS);
    expect((await waitFor(phone.social.e2ee.state, (s) => s.status === 'ready')).status).toBe('ready');
    expect(phone.platform.secureData.has(`dogpark.e2ee.${ALICE}`)).toBe(true);

    // A second device: the account has a key, this device does not.
    const laptop = backend.person(ALICE, withRealBackup());
    await laptop.social.init();
    const locked = await waitFor(laptop.social.e2ee.state, (s) => s.status !== 'loading');
    expect(locked).toEqual({ status: 'locked', hasBackup: true, reason: 'noDeviceKey' } satisfies E2eeState);
    const wrong = await laptop.social.e2ee.unlock('not the passphrase at all').catch((e: unknown) => e);
    expect(wrong).toBeInstanceOf(ChatError);
    expect((wrong as ChatError).code).toBe('wrongPassphrase');
    await laptop.social.e2ee.unlock(PASS);
    expect((await waitFor(laptop.social.e2ee.state, (s) => s.status === 'ready')).status).toBe('ready');

    // Change the passphrase on the laptop; a third device must use the new one.
    await expect(laptop.social.e2ee.changePassphrase('wrong passphrase here', 'a brand new passphrase')).rejects.toMatchObject({ code: 'wrongPassphrase' });
    await laptop.social.e2ee.changePassphrase(PASS, 'a brand new passphrase');
    const tablet = backend.person(ALICE, withRealBackup());
    await tablet.social.init();
    await waitFor(tablet.social.e2ee.state, (s) => s.status === 'locked');
    await expect(tablet.social.e2ee.unlock(PASS)).rejects.toMatchObject({ code: 'wrongPassphrase' });
    await tablet.social.e2ee.unlock('a brand new passphrase');
    expect((await waitFor(tablet.social.e2ee.state, (s) => s.status === 'ready')).status).toBe('ready');
  });

  test('removing the chat key leaves nobody named on the device, and a key swapped meanwhile still shows', async () => {
    const { backend, alice, bob } = await setUp();
    const chatId = await alice.social.chats.openDm(BOB);
    await alice.social.chats.send(chatId, { text: 'hello' });
    await messagesOf(bob, chatId, (m) => m.length === 1);
    await chatOf(alice, chatId, (c) => c.other?.e2eePublicKey !== '');
    await until(() => (alice.platform.storageData.get(`dogpark.e2eePins.${ALICE}`) ?? '').includes(BOB), 'Bob to be pinned');

    await alice.social.e2ee.forgetDevice();
    // Whoever uses this browser next learns from it no one Alice talks to.
    for (const [name, value] of alice.platform.storageData) expect(`${name}=${value}`).not.toContain(BOB);
    // While her key is away, the server publishes one of its own for Bob, and her app shows the chat.
    const swapped = crypto().generateIdentity().publicKey;
    backend.server.write((t) => void (t.user.find((u) => u.did === BOB)!.e2eePublicKey = swapped));
    const list = watch(alice.social.chats.chats);
    await chatOf(alice, chatId, (c) => c.other?.e2eePublicKey === swapped);
    // Back with her key, the device still remembers the one it first saw for Bob.
    await alice.social.e2ee.unlock(PASS);
    await waitFor(alice.social.e2ee.state, (s) => s.status === 'ready');
    expect((await chatOf(alice, chatId, (c) => c.changedKeys.length === 1)).changedKeys[0]!.did).toBe(BOB);
    await expect(alice.social.chats.createGroup('Walkers', [BOB])).rejects.toMatchObject({ code: 'keyChanged' });
    list.off();
  });
});

describe('chat engine', () => {
  test('a DM: create once, send, receive, decrypt, preview, unread, read marker, safety number', async () => {
    const { backend, alice, bob } = await setUp();
    const chatId = await alice.social.chats.openDm(BOB);
    expect(await alice.social.chats.openDm(BOB)).toBe(chatId);
    // Bob finds the same chat rather than making a second one.
    expect(await bob.social.chats.openDm(ALICE)).toBe(chatId);

    await alice.social.chats.send(chatId, { text: 'hi bob' });
    await alice.social.chats.send(chatId, { text: 'are you coming to the park?' });
    expect(texts(await messagesOf(bob, chatId, (m) => m.length === 2))).toEqual(['hi bob', 'are you coming to the park?']);

    const summary = await chatOf(bob, chatId, (c) => c.lastMessage !== null);
    expect(summary.title).toBe('Alice');
    expect(summary.kind).toBe('dm');
    expect(summary.lastMessage).toMatchObject({ preview: 'are you coming to the park?', isMine: false });
    expect(summary.unread).toBe(2);
    await bob.social.chats.markRead(chatId, 2);
    expect((await chatOf(bob, chatId, (c) => c.unread === 0)).unread).toBe(0);

    const aliceNumber = await waitFor(alice.social.chats.safetyNumber(chatId), (s) => s.status === 'ready');
    const bobNumber = await waitFor(bob.social.chats.safetyNumber(chatId), (s) => s.status === 'ready');
    expect(aliceNumber.data!.digits).toHaveLength(60);
    expect(aliceNumber.data!.digits).toBe(bobNumber.data!.digits);
    expect(aliceNumber.data!.keyChanged).toBe(false);

    // The server only ever saw ciphertext.
    expect(JSON.stringify(backend.server.tables)).not.toContain('park?');
  });

  test('sending is optimistic, a failed send stays for retry, and the retry is de-duplicated', async () => {
    const { backend, alice, bob } = await setUp();
    const chatId = await alice.social.chats.openDm(BOB);
    const list = watch(alice.social.chats.messages(chatId).messages);
    await waitFor(alice.social.chats.messages(chatId).messages, (s) => s.status === 'ready');

    backend.server.holdReducers();
    const sending = alice.social.chats.send(chatId, { text: 'pending one' });
    await waitFor(alice.social.chats.messages(chatId).messages, (s) => s.data.messages.length === 1);
    expect(list.get().data.messages[0]).toMatchObject({ delivery: 'sending', seq: null });
    backend.server.releaseAll();
    await sending;
    await tick();
    expect(list.get().data.messages.map((m) => [m.delivery, m.seq])).toEqual([['sent', 1]]);

    // Drop the connection: the send fails and stays as failed.
    alice.realtime().setStatus('disconnected');
    await expect(alice.social.chats.send(chatId, { text: 'offline' })).rejects.toBeDefined();
    const failed = list.get().data.messages.find((m) => m.delivery === 'failed')!;
    expect(failed.error).toBeTruthy();
    alice.realtime().setStatus('connected');
    await alice.social.chats.retry(failed.clientId!);
    expect(texts(await messagesOf(bob, chatId, (m) => m.length === 2))).toEqual(['pending one', 'offline']);
    // The module de-duplicates by client ID: a repeated call with the same ID adds nothing.
    const sent = backend.server.calls.filter((c) => c.reducer === 'send_chat_message').at(-1)!.args as ClientReducers['send_chat_message'];
    await alice.realtime().call('send_chat_message', { ...sent });
    expect(backend.server.tables.chatMessage.length).toBe(2);
    expect(list.get().data.messages.every((m) => m.delivery === 'sent')).toBe(true);
    list.off();
  });

  test('group chat: an added member cannot read older messages; a removed member cannot read newer ones', async () => {
    const { backend, alice, bob, carol } = await setUp({ leak: true, people: 3 });
    const chatId = await alice.social.chats.createGroup('Morning walkers', [BOB]);
    await alice.social.chats.send(chatId, { text: 'before carol' });

    await alice.social.chats.addMembers(chatId, [CAROL]);
    expect(backend.server.tables.chat[0]!.keyEpoch).toBe(2);
    await alice.social.chats.send(chatId, { text: 'after carol joined' });

    // This server misbehaves and hands Carol the whole history; she still cannot read the old part.
    expect(texts(await messagesOf(carol, chatId, (m) => m.length === 2 && m[1]!.body.kind === 'message'))).toEqual(['(noKey)', 'after carol joined']);
    const carolView = await chatOf(carol, chatId, (c) => c.titleStatus === 'ok');
    expect(carolView.title).toBe('Morning walkers');
    expect(carolView.members.map((m) => m.person.displayName)).toEqual(['Carol', 'Alice', 'Bob']);
    // Bob read the chat while he was in it. His device keeps the keys it opened; the server's copies go when he does.
    expect(texts(await messagesOf(bob, chatId, (m) => m.length === 2 && m[1]!.body.kind === 'message'))).toEqual(['before carol', 'after carol joined']);

    await alice.social.chats.removeMember(chatId, BOB);
    expect(backend.server.tables.chatKey.filter((k) => k.recipientDid === BOB)).toEqual([]);
    const epoch3Recipients = backend.server.tables.chatKey.filter((k) => k.epoch === 3).map((k) => k.recipientDid).sort();
    expect(epoch3Recipients).toEqual([ALICE, CAROL]);
    await alice.social.chats.send(chatId, { text: 'after bob left' });

    // Bob's device kept the old keys, and the leaky server still sends him the messages, but the new one is sealed away.
    expect(texts(await messagesOf(bob, chatId, (m) => m.length === 3 && m[2]!.body.kind !== 'message'))).toEqual(['before carol', 'after carol joined', '(noKey)']);
    expect(texts(await messagesOf(carol, chatId, (m) => m.length === 3))).toEqual(['(noKey)', 'after carol joined', 'after bob left']);
    // The title was re-encrypted for the new epoch.
    expect((await chatOf(alice, chatId, (c) => c.keyEpoch === 3 && c.titleStatus === 'ok')).title).toBe('Morning walkers');
  });

  test('an honest server shows an added member nothing from before they joined', async () => {
    const { alice, bob, carol } = await setUp({ people: 3 });
    const chatId = await alice.social.chats.createGroup('Park cleanup', [BOB]);
    await alice.social.chats.send(chatId, { text: 'old news' });
    await alice.social.chats.addMembers(chatId, [CAROL]);
    await bob.social.chats.send(chatId, { text: 'welcome carol' });
    const carolMessages = await messagesOf(carol, chatId, (m) => m.length === 1);
    expect(texts(carolMessages)).toEqual(['welcome carol']);
    expect(carolMessages[0]!.sender.displayName).toBe('Bob');
    expect(await waitFor(carol.social.chats.messages(chatId).messages, (s) => s.status === 'ready').then((s) => s.data.hasMore)).toBe(false);
  });

  test('two membership changes at once: the second is rebuilt on top of the first', async () => {
    const { backend, alice, bob, carol, dave } = await setUp({ people: 4 });
    const chatId = await alice.social.chats.createGroup('Dog walkers', [BOB, CAROL]);
    // Make sure both have loaded the chat before racing.
    await chatOf(carol, chatId, (c) => c.titleStatus === 'ok');
    await chatOf(alice, chatId, (c) => c.titleStatus === 'ok');

    backend.server.holdReducers();
    const adding = alice.social.chats.addMembers(chatId, [DAVE]);
    const leaving = carol.social.chats.leave(chatId);
    await waitForHeld(backend, 2);
    // Both computed epoch 2. Let Carol's leave land first; Alice's add is then refused and retried.
    const carolIndex = backend.server.heldCalls.findIndex((c) => c.did === CAROL);
    backend.server.releaseOne(carolIndex);
    backend.server.releaseOne(0);
    await waitForHeld(backend, 1);
    backend.server.releaseAll();
    await Promise.all([adding, leaving]);

    const chat = backend.server.tables.chat.find((c) => c.id === chatId)!;
    expect(chat.keyEpoch).toBe(3);
    const members = backend.server.tables.chatMember.filter((m) => m.chatId === chatId).map((m) => m.memberDid).sort();
    expect(members).toEqual([ALICE, BOB, DAVE]);
    expect(backend.server.tables.chatKey.filter((k) => k.chatId === chatId && k.epoch === 3).map((k) => k.recipientDid).sort()).toEqual([ALICE, BOB, DAVE]);
    const refused = backend.server.calls.filter((c) => c.reducer === 'add_chat_members').map((c) => (c.args as { newEpoch: number }).newEpoch);
    expect(refused).toEqual([2, 3]);

    await alice.social.chats.send(chatId, { text: 'hello dave' });
    expect(texts(await messagesOf(dave, chatId, (m) => m.length === 1))).toEqual(['hello dave']);
    expect((await chatOf(dave, chatId, (c) => c.titleStatus === 'ok')).title).toBe('Dog walkers');
    void bob;
  });

  test('a message that does not decrypt is shown as such and the rest of the list is fine', async () => {
    const { backend, alice, bob } = await setUp();
    const chatId = await alice.social.chats.openDm(BOB);
    await alice.social.chats.send(chatId, { text: 'first' });
    backend.server.write((t) => {
      const chat = t.chat.find((c) => c.id === chatId)!;
      const seq = backend.server.nextSeq(`chat:${chatId}`);
      chat.messageSeq = seq;
      t.chatMessage.push({ id: `${chatId}#${seq}`, chatId, seq, senderDid: ALICE, epoch: 1, nonce: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', ciphertext: 'bm90IHJlYWxseSBjaXBoZXJ0ZXh0', createdAt: Date.now(), deleted: false });
    });
    await alice.social.chats.send(chatId, { text: 'third' });
    expect(texts(await messagesOf(bob, chatId, (m) => m.length === 3))).toEqual(['first', '(corrupt)', 'third']);
    // The preview of a chat whose newest message is fine is unaffected.
    expect((await chatOf(bob, chatId, (c) => c.lastMessage?.preview === 'third')).unread).toBe(3);
  });

  test('a locked device shows messages as locked, and they decrypt once unlocked', async () => {
    const { backend, alice } = await setUp();
    const chatId = await alice.social.chats.openDm(BOB);
    await alice.social.chats.send(chatId, { text: 'secret plans' });
    const laptop = backend.person(ALICE, crypto());
    await laptop.social.init();
    await waitFor(laptop.social.e2ee.state, (s) => s.status === 'locked');
    expect(texts(await messagesOf(laptop, chatId, (m) => m.length === 1))).toEqual(['(locked)']);
    await expect(laptop.social.chats.send(chatId, { text: 'x' })).rejects.toMatchObject({ code: 'locked' });
    await laptop.social.e2ee.unlock(PASS);
    expect(texts(await messagesOf(laptop, chatId, (m) => m[0]?.body.kind === 'message'))).toEqual(['secret plans', 'x']);
  });

  test('someone without a key cannot be added, and their name is given', async () => {
    const { backend, alice } = await setUp();
    backend.addUser('did:plc:eve', 'eve.test', 'Eve');
    const error = await alice.social.chats.createGroup('x', ['did:plc:eve']).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'noPublicKey' });
    expect((error as Error).message).toContain('Eve');
  });

  test('encrypted attachments: checked, shrunk when large, encrypted, uploaded, downloaded and decrypted', async () => {
    const { backend, alice, bob } = await setUp();
    const chatId = await alice.social.chats.openDm(BOB);
    const photo = new Uint8Array(5000).map((_, i) => i % 251);
    await alice.social.chats.sendFiles(chatId, [fakeFile('dog.png', 'image/png', photo)], { text: 'look' });
    // The server holds only ciphertext.
    for (const bytes of backend.media.values()) expect(Buffer.from(bytes).includes(Buffer.from(photo.slice(0, 64)))).toBe(false);

    const [message] = await messagesOf(bob, chatId, (m) => m.length === 1);
    expect(message!.body.kind).toBe('message');
    const payload = (message!.body as { kind: 'message'; payload: import('@dogpark/shared').ChatPayload }).payload;
    expect(payload.text).toBe('look');
    const ref = payload.media![0]!;
    expect(ref).toMatchObject({ kind: 'image', name: 'dog.png', size: 5000 });
    expect(ref.thumb).toMatchObject({ width: 320, height: 240 });
    // The photo went up as it was, so its own size is not known, and the thumbnail's is not claimed for it.
    expect(ref.width).toBeUndefined();
    expect(ref.height).toBeUndefined();
    expect(await bob.social.chats.openAttachment(ref)).toEqual(photo);
    expect((await bob.social.chats.openAttachment(ref, true)).length).toBeGreaterThan(0);

    // A document over the limit is refused before anything is uploaded.
    const uploads = backend.media.size;
    const bigDoc = { ...fakeFile('big.pdf', 'application/pdf', new Uint8Array(1)), size: 30 * 1024 * 1024 };
    await expect(alice.social.chats.sendFiles(chatId, [bigDoc])).rejects.toMatchObject({ code: 'invalid' });
    expect(backend.media.size).toBe(uploads);

    // An image over the limit is shrunk on the device first.
    const bigPhoto = { ...fakeFile('huge.jpg', 'image/jpeg', new Uint8Array(2000).fill(7)), size: 30 * 1024 * 1024 };
    await alice.social.chats.sendFiles(chatId, [bigPhoto]);
    const [, second] = await messagesOf(bob, chatId, (m) => m.length === 2);
    const shrunk = (second!.body as { kind: 'message'; payload: import('@dogpark/shared').ChatPayload }).payload.media![0]!;
    expect(shrunk).toMatchObject({ mime: 'image/jpeg', width: 2560 });
    expect(shrunk.size).toBeLessThanOrEqual(25 * 1024 * 1024);
  });

  test('a photo is re-encoded before it is sent, whatever its size, and a HEIC goes as what the device can write', async () => {
    const { alice, bob } = await setUp();
    const chatId = await alice.social.chats.openDm(BOB);
    // The fake encoder keeps the bytes and renames the file; a real one writes a JPEG with no
    // metadata. What is checked here is that a small photo goes through it at all.
    const shrinks: string[] = [];
    const shrinkImage = alice.platform.shrinkImage.bind(alice.platform);
    alice.platform.shrinkImage = (file, options) => {
      shrinks.push(`${file.name} ${options.maxDimension}`);
      return shrinkImage(file, options);
    };
    await alice.social.chats.sendFiles(chatId, [fakeFile('IMG_0001.HEIC', 'image/heic', new Uint8Array(3000).fill(5)), fakeFile('beach.jpg', 'image/jpeg', new Uint8Array(3000).fill(6))]);
    const [message] = await messagesOf(bob, chatId, (m) => m.length === 1);
    const media = (message!.body as { kind: 'message'; payload: import('@dogpark/shared').ChatPayload }).payload.media!;
    expect(media.map((ref) => [ref.name, ref.mime, ref.width])).toEqual([
      ['IMG_0001.jpg', 'image/jpeg', 2560],
      ['beach.jpg', 'image/jpeg', 2560],
    ]);
    // Each photo once at full size and once for its thumbnail.
    expect(shrinks).toEqual(['IMG_0001.HEIC 2560', 'IMG_0001.jpg 320', 'beach.jpg 2560', 'beach.jpg 320']);

    // A device that cannot read the photo does not send it as it is: its location would go too.
    alice.platform.shrinkImage = () => Promise.reject(new Error('IMG_0002.HEIC could not be read as an image.'));
    const refused = alice.social.chats.sendFiles(chatId, [fakeFile('IMG_0002.HEIC', 'image/heic', new Uint8Array(3000).fill(5))]);
    await expect(refused).rejects.toMatchObject({ code: 'invalid', message: expect.stringContaining('where it was taken could not be removed') });
    const after = await messagesOf(bob, chatId, (m) => m.length >= 1);
    expect(after.length).toBe(1);
  });

  test('deleting a message with attachments deletes its files from the server too', async () => {
    const { backend, alice, bob } = await setUp();
    const chatId = await alice.social.chats.openDm(BOB);
    await alice.social.chats.sendFiles(chatId, [fakeFile('dog.png', 'image/png', new Uint8Array(5000).fill(3))], { text: 'look' });
    await alice.social.chats.send(chatId, { text: 'and this stays' });
    const [first] = await messagesOf(alice, chatId, (m) => m.length === 2);
    // The photo and its thumbnail.
    expect(backend.media.size).toBe(2);

    await alice.social.chats.deleteMessage(chatId, first!.seq!);
    expect(backend.media.size).toBe(0);
    const after = await messagesOf(bob, chatId, (m) => m.length === 2 && m[0]!.body.kind === 'deleted');
    expect(texts(after)).toEqual(['(deleted)', 'and this stays']);
  });

  test('rename, mute and leave', async () => {
    const { alice, bob } = await setUp();
    const chatId = await alice.social.chats.createGroup('', [BOB]);
    expect((await chatOf(bob, chatId)).title).toBe('Alice');
    await alice.social.chats.rename(chatId, 'Sunday hikes');
    expect((await chatOf(bob, chatId, (c) => c.titleStatus === 'ok')).title).toBe('Sunday hikes');
    await bob.social.chats.setMuted(chatId, true);
    await alice.social.chats.send(chatId, { text: 'x' });
    await chatOf(bob, chatId, (c) => c.muted && c.unread === 1);
    expect(await waitFor(bob.social.chats.unreadTotal, () => true)).toBe(0);
    await bob.social.chats.leave(chatId);
    await waitFor(bob.social.chats.chats, (s) => !s.data.some((c) => c.id === chatId));
    expect((await chatOf(alice, chatId, (c) => c.members.length === 1)).title).toBe('Sunday hikes');
  });

  test('a timed mute quiets a chat until it runs out, and counts for the unread badge', async () => {
    const { alice, bob } = await setUp();
    const chatId = await alice.social.chats.createGroup('', [BOB]);
    await alice.social.chats.send(chatId, { text: 'x' });
    await chatOf(bob, chatId, (c) => c.unread === 1 && !c.muted && c.mutedUntil === 0);
    expect(await waitFor(bob.social.chats.unreadTotal, (n) => n === 1)).toBe(1);

    await bob.social.notifySettings.muteChat(chatId, 400);
    const muted = await chatOf(bob, chatId, (c) => c.muted);
    expect(muted.mutedUntil).toBeGreaterThan(Date.now());
    expect(await waitFor(bob.social.chats.unreadTotal, (n) => n === 0)).toBe(0);
    // Nothing else changes when it runs out; the chat is loud again by itself.
    const after = await chatOf(bob, chatId, (c) => !c.muted);
    expect(after.mutedUntil).toBe(0);
    expect(await waitFor(bob.social.chats.unreadTotal, (n) => n === 1)).toBe(1);

    // "Forever" is the member's own flag, and unmuting clears both.
    await bob.social.notifySettings.muteChat(chatId, 'forever');
    expect((await chatOf(bob, chatId, (c) => c.muted)).mutedUntil).toBe(0);
    await bob.social.notifySettings.muteChat(chatId, null);
    await chatOf(bob, chatId, (c) => !c.muted);
  });

  test('a chat key opened on this device still opens after the person who sealed it replaces their key', async () => {
    const { backend, alice, bob } = await setUp();
    const chatId = await alice.social.chats.openDm(BOB);
    await alice.social.chats.send(chatId, { text: 'see you at the park' });
    expect(texts(await messagesOf(bob, chatId, (m) => m.length === 1))).toEqual(['see you at the park']);
    // Bob's device kept its own sealed copy of the chat key, which holds no readable key material.
    const keptName = `dogpark.chatKeys.${BOB}`;
    for (let i = 0; i < 200 && !bob.platform.storageData.has(keptName); i++) await tick();
    const kept = JSON.parse(bob.platform.storageData.get(keptName) ?? '{}') as Record<string, { s: string; by: string }>;
    expect(Object.keys(kept)).toEqual([`${chatId}#1`]);
    expect(kept[`${chatId}#1`]!.by).toBe(ALICE);

    // Alice forgot her passphrase and starts over. Bob's device goes on opening what she sealed
    // with the key it first saw for her, and its kept copy needs nobody's key but Bob's.
    const before = alice.social.e2ee.state;
    const oldKey = (await waitFor(before, (s) => s.status === 'ready')) as { status: 'ready'; publicKey: string };
    await alice.social.e2ee.reset('a completely new passphrase');
    await waitFor(alice.social.e2ee.state, (s) => s.status === 'ready' && s.publicKey !== oldKey.publicKey);
    await waitFor(bob.social.people.person(ALICE), (p) => p.e2eePublicKey !== '' && p.e2eePublicKey !== oldKey.publicKey);

    // The same device after a restart reads the history from its kept copy.
    const restarted = backend.person(BOB, crypto(), bob.platform);
    await restarted.social.init();
    await waitFor(restarted.social.e2ee.state, (s) => s.status === 'ready');
    await waitFor(restarted.social.people.person(ALICE), (p) => p.e2eePublicKey !== '' && p.e2eePublicKey !== oldKey.publicKey);
    expect(texts(await messagesOf(restarted, chatId, (m) => m.length === 1))).toEqual(['see you at the park']);

    // A device that never opened the key cannot: it knows only the key Alice publishes now, and
    // that is the price of checking who sealed it.
    const fresh = await newDevice(backend, BOB);
    expect(texts(await messagesOf(fresh, chatId, (m) => m.length === 1))).toEqual(['(corrupt)']);
  });
});

describe('what the server cannot do', () => {
  test('a direct message: a key from anyone but its two members is never used, in the list or not', async () => {
    const { backend, alice, bob } = await setUp();
    const chatId = await alice.social.chats.openDm(BOB);
    await alice.social.chats.send(chatId, { text: 'hello at epoch 1' });
    await messagesOf(bob, chatId, (m) => m.length === 1);
    const before = backend.server.tables.chatMessage.length;

    // The server moves the chat to an epoch whose key it chose, sealed by an account of its own.
    const c = crypto();
    const mallory = addMallory(backend);
    const evilKey = c.newChatKey();
    const present = (epoch: number, claimed: string[]) => {
      const forged = c.wrapForMembers(evilKey, mallory, claimed.map((did) => published(backend, did)), { chatId, epoch }, null);
      backend.server.write((t) => {
        const chat = t.chat.find((x) => x.id === chatId)!;
        chat.keyEpoch = epoch;
        chat.keyedEpoch = epoch;
        for (const k of forged) {
          if (k.did !== MALLORY) t.chatKey.push({ id: `${chatId}#${epoch}#${k.did}`, chatId, recipientDid: k.did, epoch, wrappedKey: k.wrappedKey, wrappedBy: MALLORY });
        }
      });
    };
    present(2, [ALICE, BOB]);
    await expect(alice.social.chats.send(chatId, { text: 'secret after the swap' })).rejects.toMatchObject({ code: 'keyUnavailable' });
    await expect(bob.social.chats.send(chatId, { text: 'me too' })).rejects.toMatchObject({ code: 'keyUnavailable' });

    // It tries again with its account shown as a member, and a gap in the epochs as if people had
    // come and gone. A direct message is between the two people its ID names, whatever is shown.
    backend.server.write((t) => {
      t.chatMember.push({ id: `${chatId}#${MALLORY}`, chatId, memberDid: MALLORY, role: 'member', addedBy: BOB, joinedAt: Date.now(), joinedSeq: 0, lastReadSeq: 0, muted: false });
    });
    present(5, [ALICE, BOB, MALLORY]);
    await expect(alice.social.chats.send(chatId, { text: 'still secret' })).rejects.toMatchObject({ code: 'keyUnavailable' });
    expect(backend.server.tables.chatMessage.length).toBe(before);
    // A device that has never seen the chat is no easier to fool.
    const fresh = await newDevice(backend, ALICE);
    await expect(fresh.social.chats.send(chatId, { text: 'from the new phone' })).rejects.toMatchObject({ code: 'keyUnavailable' });
    expect(backend.server.tables.chatMessage.length).toBe(before);
  });

  test('a direct message cannot be made between people its ID does not name', async () => {
    const { alice, bob } = await setUp();
    const c = crypto();
    const wrong = c.dmId(ALICE, CAROL);
    expect(wrong).not.toBe(c.dmId(ALICE, BOB));
    expect(c.dmId(BOB, ALICE)).toBe(c.dmId(ALICE, BOB));
    const keys = c.wrapForMembers(c.newChatKey(), identityOf(alice), [identityPublic(alice, c), identityPublic(bob, c)], { chatId: wrong, epoch: 1 }, null);
    await expect(alice.realtime().call('create_chat', { chatId: wrong, kind: 'dm', title: '', keys })).rejects.toThrow('Invalid chat ID');
    await expect(alice.realtime().call('create_chat', { chatId: c.randomId(), kind: 'dm', title: '', keys })).rejects.toThrow('Invalid chat ID');
    await expect(alice.realtime().call('create_chat', { chatId: c.dmId(ALICE, BOB), kind: 'group', title: '', keys })).rejects.toThrow('Invalid chat ID');
  });

  test('a group chat: the next epoch\'s key must come from someone who held the last one', async () => {
    const { backend, alice, bob } = await setUp();
    const chatId = await alice.social.chats.createGroup('Morning walkers', [BOB]);
    await alice.social.chats.send(chatId, { text: 'hello' });
    await messagesOf(bob, chatId, (m) => m.length === 1);
    const before = backend.server.tables.chatMessage.length;

    // The server adds an account of its own, in plain sight, and presents a key from it.
    const c = crypto();
    const mallory = addMallory(backend);
    const evilKey = c.newChatKey();
    const forged = c.wrapForMembers(evilKey, mallory, [ALICE, BOB, MALLORY].map((did) => published(backend, did)), { chatId, epoch: 2 }, null);
    backend.server.write((t) => {
      const chat = t.chat.find((x) => x.id === chatId)!;
      chat.keyEpoch = 2;
      chat.keyedEpoch = 2;
      t.chatMember.push({ id: `${chatId}#${MALLORY}`, chatId, memberDid: MALLORY, role: 'member', addedBy: BOB, joinedAt: Date.now(), joinedSeq: 0, lastReadSeq: 0, muted: false });
      for (const k of forged) t.chatKey.push({ id: `${chatId}#2#${k.did}`, chatId, recipientDid: k.did, epoch: 2, wrappedKey: k.wrappedKey, wrappedBy: MALLORY });
    });
    // Alice runs the chat, so a key that does not open is one she would start again from her own;
    // but not for Mallory, whom that key was not made for.
    await expect(alice.social.chats.send(chatId, { text: 'who is Mallory?' })).rejects.toMatchObject({ code: 'untrusted' });
    await expect(bob.social.chats.send(chatId, { text: 'who is Mallory?' })).rejects.toMatchObject({ code: 'keyUnavailable' });
    expect(backend.server.tables.chatMessage.length).toBe(before);
    expect(backend.server.tables.chatKey.filter((k) => k.recipientDid === MALLORY && k.wrappedBy !== MALLORY)).toEqual([]);
  });

  test('a group chat: an account the server added cannot give a device its key by skipping an epoch', async () => {
    const { backend, alice, bob } = await setUp();
    const chatId = await alice.social.chats.createGroup('Morning walkers', [BOB]);
    await alice.social.chats.send(chatId, { text: 'hello' });
    await messagesOf(bob, chatId, (m) => m.length === 1);
    const before = backend.server.tables.chatMessage.length;

    // As above, but at epoch 3, as if Alice and Bob had each missed one: no link is owed to a key
    // a device never had.
    const c = crypto();
    const mallory = addMallory(backend);
    const forged = c.wrapForMembers(c.newChatKey(), mallory, [ALICE, BOB, MALLORY].map((did) => published(backend, did)), { chatId, epoch: 3 }, null);
    backend.server.write((t) => {
      const chat = t.chat.find((x) => x.id === chatId)!;
      chat.keyEpoch = 3;
      chat.keyedEpoch = 3;
      t.chatMember.push({ id: `${chatId}#${MALLORY}`, chatId, memberDid: MALLORY, role: 'member', addedBy: BOB, joinedAt: Date.now(), joinedSeq: 0, lastReadSeq: 0, muted: false });
      for (const k of forged) t.chatKey.push({ id: `${chatId}#3#${k.did}`, chatId, recipientDid: k.did, epoch: 3, wrappedKey: k.wrappedKey, wrappedBy: MALLORY });
    });
    for (const person of [alice, bob]) {
      expect((await chatOf(person, chatId, (x) => x.unknownKey !== null)).unknownKey).toMatchObject({ epoch: 3, from: { did: MALLORY } });
      await expect(person.social.chats.send(chatId, { text: 'who is Mallory?' })).rejects.toMatchObject({ code: 'untrusted' });
    }
    expect(backend.server.tables.chatMessage.length).toBe(before);
    expect(backend.server.tables.chatKey.filter((k) => k.recipientDid === MALLORY && k.wrappedBy !== MALLORY)).toEqual([]);
  });

  test('someone added back reads on by themselves when the person who did it was in the chat, and after saying so when not', async () => {
    const { alice, bob, carol } = await setUp({ people: 3 });
    const chatId = await alice.social.chats.createGroup('Morning walkers', [BOB]);
    await alice.social.chats.send(chatId, { text: 'one' });
    await messagesOf(bob, chatId, (m) => m.length === 1);

    // Alice, whom Bob knows from the chat, removes him and adds him back.
    await alice.social.chats.removeMember(chatId, BOB);
    await alice.social.chats.addMembers(chatId, [BOB]);
    await alice.social.chats.send(chatId, { text: 'two' });
    await messagesOf(bob, chatId, (m) => texts(m).includes('two'));
    expect((await chatOf(bob, chatId)).unknownKey).toBeNull();

    // Then again, but Carol, who joined while he was out, is the one who adds him.
    await alice.social.chats.removeMember(chatId, BOB);
    await alice.social.chats.addMembers(chatId, [CAROL]);
    await alice.social.chats.setRole(chatId, CAROL, 'admin');
    await chatOf(carol, chatId, (c) => c.canManage && c.titleStatus === 'ok');
    await carol.social.chats.addMembers(chatId, [BOB]);
    await carol.social.chats.send(chatId, { text: 'three' });
    const { unknownKey } = await chatOf(bob, chatId, (c) => c.unknownKey !== null);
    expect(unknownKey!.from.did).toBe(CAROL);
    await expect(bob.social.chats.send(chatId, { text: 'who are you?' })).rejects.toMatchObject({ code: 'untrusted' });
    // What is accepted is the key that was shown, by the person who was shown.
    await expect(bob.social.chats.acceptNewKey(chatId, unknownKey!.epoch, ALICE)).rejects.toMatchObject({ code: 'conflict' });
    await expect(bob.social.chats.acceptNewKey(chatId, unknownKey!.epoch - 1, CAROL)).rejects.toMatchObject({ code: 'conflict' });
    await bob.social.chats.acceptNewKey(chatId, unknownKey!.epoch, CAROL);
    await messagesOf(bob, chatId, (m) => texts(m).includes('three'));
    expect(await chatOf(bob, chatId, (c) => c.unknownKey === null)).toMatchObject({ keyProblem: null, title: 'Morning walkers' });
    await bob.social.chats.send(chatId, { text: 'four' });
    await messagesOf(alice, chatId, (m) => texts(m).includes('four'));
  });

  test('a chat someone "left" is never given its next key for somebody the server added', async () => {
    for (const kind of ['group', 'dm'] as const) {
      const { backend, alice, bob } = await setUp();
      const chatId = kind === 'group' ? await alice.social.chats.createGroup('Secret title', [BOB]) : await alice.social.chats.openDm(BOB);
      // Both apps open, as an app on screen supplies a missing key by itself.
      const lists = [watch(alice.social.chats.chats), watch(bob.social.chats.chats)];
      await alice.social.chats.send(chatId, { text: 'before' });
      await messagesOf(bob, chatId, (m) => m.length === 1);

      // The server adds an account of its own and moves the chat on as if someone had left.
      addMallory(backend);
      backend.server.write((t) => {
        t.chatMember.push({ id: `${chatId}#${MALLORY}`, chatId, memberDid: MALLORY, role: 'member', addedBy: BOB, joinedAt: Date.now(), joinedSeq: 0, lastReadSeq: 0, muted: false });
        const chat = t.chat.find((x) => x.id === chatId)!;
        chat.keyedEpoch = chat.keyEpoch;
        chat.keyEpoch += 1;
      });
      // Each device says so in the chat, and refuses when asked to send or change it.
      for (const person of [alice, bob]) expect((await chatOf(person, chatId, (c) => c.keyProblem !== null)).keyProblem).toMatch(/shown in this chat|not between/);
      await expect(alice.social.chats.send(chatId, { text: 'top secret' })).rejects.toMatchObject({ code: 'untrusted' });
      await expect(bob.social.chats.send(chatId, { text: 'top secret' })).rejects.toMatchObject({ code: 'untrusted' });
      if (kind === 'group') await expect(alice.social.chats.addMembers(chatId, [CAROL])).rejects.toMatchObject({ code: 'untrusted' });
      expect(backend.server.calls.filter((c) => c.reducer === 'rekey_chat' || c.reducer === 'add_chat_members')).toEqual([]);
      expect(backend.server.tables.chatKey.filter((k) => k.recipientDid === MALLORY)).toEqual([]);

      // Without the stranger, the people the last key was made for get the next one as usual.
      backend.server.write((t) => void (t.chatMember = t.chatMember.filter((m) => m.memberDid !== MALLORY)));
      await alice.social.chats.send(chatId, { text: 'after' });
      // (The refused sends stay on each device, marked failed, until retried or discarded.)
      const sent = (m: ChatMessageView[]) => m.filter((x) => x.delivery === 'sent');
      expect(texts(sent(await messagesOf(bob, chatId, (m) => sent(m).length === 2)))).toEqual(['before', 'after']);
      expect((await chatOf(alice, chatId)).keyProblem).toBeNull();
      for (const list of lists) list.off();
    }
  });

  test('keys kept before lists were kept: the list is learned from a key it matches, never taken on trust', async () => {
    const { backend, alice, bob, carol } = await setUp({ people: 3 });
    const chatId = await alice.social.chats.createGroup('Trail crew', [BOB, CAROL]);
    await alice.social.chats.send(chatId, { text: 'all three' });
    await messagesOf(bob, chatId, (m) => m.length === 1);
    await messagesOf(carol, chatId, (m) => m.length === 1);
    // Alice's phone as an older version left it: keys kept with no list of the people they were for.
    const kept = JSON.parse(alice.platform.storageData.get(`dogpark.chatKeys.${ALICE}`)!) as Record<string, { s: string; by: string; m?: string[] }>;
    expect(kept[`${chatId}#1`]!.m?.slice().sort()).toEqual([ALICE, BOB, CAROL]);
    const older = async () => {
      const phone = backend.person(ALICE, crypto());
      for (const name of [`dogpark.e2ee.${ALICE}`]) phone.platform.secureData.set(name, alice.platform.secureData.get(name)!);
      phone.platform.storageData.set(`dogpark.e2eePins.${ALICE}`, alice.platform.storageData.get(`dogpark.e2eePins.${ALICE}`)!);
      phone.platform.storageData.set(`dogpark.chatKeys.${ALICE}`, JSON.stringify(Object.fromEntries(Object.entries(kept).map(([id, { s, by }]) => [id, { s, by }]))));
      await phone.social.init();
      await waitFor(phone.social.e2ee.state, (st) => st.status === 'ready');
      return phone;
    };

    // Started while the chat still shows the people its key was made for: it learns the list then.
    const phone = await older();
    expect(texts(await messagesOf(phone, chatId, (m) => m.length === 1))).toEqual(['all three']);
    await until(() => !!JSON.parse(phone.platform.storageData.get(`dogpark.chatKeys.${ALICE}`) ?? '{}')[`${chatId}#1`]?.m, 'the list to be kept');

    // Started after Carol left, with nothing it can check the list against: it will not supply the
    // key itself, says why, and reads on once somebody who can has.
    backend.server.write((t) => {
      const chat = t.chat.find((c) => c.id === chatId)!;
      t.chatMember = t.chatMember.filter((m) => !(m.chatId === chatId && m.memberDid === CAROL));
      chat.keyedEpoch = chat.keyEpoch;
      chat.keyEpoch += 1;
    });
    const unsure = await older();
    expect((await chatOf(unsure, chatId, (c) => c.keyProblem !== null)).keyProblem).toContain('cannot tell who');
    await expect(unsure.social.chats.send(chatId, { text: 'from the old phone' })).rejects.toMatchObject({ code: 'untrusted' });
    // The other phone learned the list while the chat still showed Carol, so it supplies the key.
    await phone.social.chats.send(chatId, { text: 'Carol left' });
    const sent = (m: ChatMessageView[]) => m.filter((x) => x.delivery === 'sent');
    expect(texts(sent(await messagesOf(unsure, chatId, (m) => sent(m).length === 2)))).toEqual(['all three', 'Carol left']);
    await unsure.social.chats.send(chatId, { text: 'from the old phone' });
    expect(texts(await messagesOf(bob, chatId, (m) => m.length === 3))).toEqual(['all three', 'Carol left', 'from the old phone']);
  });

  test('a member cannot break a group chat for good: its owner starts again from the key they trust', async () => {
    const { backend, alice, bob, carol } = await setUp({ people: 3 });
    const chatId = await alice.social.chats.createGroup('Organisers', [BOB, CAROL]);
    await alice.social.chats.send(chatId, { text: 'hi' });
    await messagesOf(bob, chatId, (m) => m.length === 1);
    await messagesOf(carol, chatId, (m) => m.length === 1);
    // Carol, an ordinary member, moves the chat to a key that opens for nobody.
    const epoch = backend.server.tables.chat.find((c) => c.id === chatId)!.keyEpoch;
    await carol.realtime().call('rekey_chat', { chatId, newEpoch: epoch + 1, title: 'AAAA', keys: [ALICE, BOB, CAROL].map((did) => ({ did, wrappedKey: 'AAAA' })) });

    // Bob cannot send, and is told who can help; the name is still the one Alice gave it.
    await expect(bob.social.chats.send(chatId, { text: 'hello?' })).rejects.toMatchObject({ code: 'keyUnavailable' });
    expect((await chatOf(bob, chatId, (c) => c.keyProblem !== null)).keyProblem).toContain('owner or an admin');
    expect((await chatOf(bob, chatId, (c) => c.titleStatus === 'ok')).title).toBe('Organisers');
    // Alice runs the chat: her next message gives it a key again, built on the last one she trusts.
    await alice.social.chats.send(chatId, { text: 'still here' });
    await alice.social.chats.removeMember(chatId, CAROL);
    await alice.social.chats.rename(chatId, 'Organisers 2');
    const sent = (m: ChatMessageView[]) => m.filter((x) => x.delivery === 'sent');
    expect(texts(sent(await messagesOf(bob, chatId, (m) => sent(m).length === 2)))).toEqual(['hi', 'still here']);
    await bob.social.chats.send(chatId, { text: 'back' });
    expect(texts(await messagesOf(alice, chatId, (m) => m.length === 3))).toEqual(['hi', 'still here', 'back']);
    expect((await chatOf(bob, chatId, (c) => c.title === 'Organisers 2')).keyProblem).toBeNull();
    expect(backend.server.tables.chatKey.some((k) => k.recipientDid === CAROL && k.epoch > epoch + 1)).toBe(false);
  });

  test('nor split it: people given different keys by a member meet again at the owner\'s next one', async () => {
    const { backend, alice, bob, carol } = await setUp({ people: 3 });
    const chatId = await alice.social.chats.createGroup('Organisers', [BOB, CAROL]);
    await alice.social.chats.send(chatId, { text: 'hi' });
    for (const person of [bob, carol]) await messagesOf(person, chatId, (m) => m.length === 1);
    // Carol gives Bob a key that is good and Alice one that is not.
    const run = backend.server.runReducer.bind(backend.server);
    backend.server.runReducer = ((did: string, reducer: keyof ClientReducers, args: ClientReducers[keyof ClientReducers]) =>
      run(did, reducer, (reducer === 'rekey_chat' && did === CAROL ? { ...(args as ClientReducers['rekey_chat']), keys: (args as ClientReducers['rekey_chat']).keys.map((k) => (k.did === ALICE ? { ...k, wrappedKey: 'AAAA' } : k)) } : args) as never)) as typeof backend.server.runReducer;
    await carol.social.e2ee.acceptKey(BOB, published(backend, BOB).publicKey);
    await chatOf(bob, chatId, (c) => c.keyEpoch === 2 && c.keyProblem === null);
    await bob.social.chats.send(chatId, { text: 'only Carol can read this' });

    // Alice starts again from the key before, and Bob follows her though his device trusts the one
    // between: she was among the people that key was made for.
    await alice.social.chats.send(chatId, { text: 'from Alice' });
    await messagesOf(bob, chatId, (m) => texts(m).includes('from Alice'));
    await bob.social.chats.send(chatId, { text: 'from Bob' });
    await messagesOf(alice, chatId, (m) => texts(m).includes('from Bob'));
  });

  test('an ordinary member supplying a key cannot rename the chat, and a name that will not open never blocks a removal', async () => {
    const { backend, alice, bob, carol, dave } = await setUp({ people: 4 });
    const chatId = await alice.social.chats.createGroup('Organisers', [BOB, CAROL, DAVE]);
    await alice.social.chats.send(chatId, { text: 'hi' });
    for (const person of [carol, dave]) await messagesOf(person, chatId, (m) => m.length === 1);
    // Dave leaves and Carol supplies the next key, with a name of her own slipped in on the way.
    const run = backend.server.runReducer.bind(backend.server);
    backend.server.runReducer = ((did: string, reducer: keyof ClientReducers, args: ClientReducers[keyof ClientReducers]) =>
      run(did, reducer, (reducer === 'rekey_chat' && did === CAROL ? { ...(args as ClientReducers['rekey_chat']), title: 'AAAA' } : args) as never)) as typeof backend.server.runReducer;
    await dave.social.chats.leave(chatId);
    await carol.social.chats.send(chatId, { text: 'Dave left' });
    expect(backend.server.calls.some((c) => c.reducer === 'rekey_chat' && c.did === CAROL)).toBe(true);
    expect((await chatOf(bob, chatId, (c) => c.keyEpoch === 3 && c.titleStatus === 'ok')).title).toBe('Organisers');

    // An owner's own key change with a name nobody can read (a device of an older version, say).
    backend.server.write((t) => {
      const chat = t.chat.find((c) => c.id === chatId)!;
      chat.title = 'AAAA';
      chat.titleEpoch = 0;
    });
    await alice.social.chats.removeMember(chatId, CAROL);
    expect((await chatOf(bob, chatId, (c) => c.keyEpoch === 4)).members.map((m) => m.did).sort()).toEqual([ALICE, BOB]);
    await alice.social.chats.rename(chatId, 'Two of us');
    expect((await chatOf(bob, chatId, (c) => c.titleStatus === 'ok')).title).toBe('Two of us');
  });

  test('a chat whose member list is not the one its key was made for is not sent to', async () => {
    const { backend, alice, bob } = await setUp();
    const chatId = await alice.social.chats.createGroup('Morning walkers', [BOB]);
    await alice.social.chats.send(chatId, { text: 'hello' });
    await messagesOf(bob, chatId, (m) => m.length === 1);
    const before = backend.server.tables.chatMessage.length;

    addMallory(backend);
    const listed = { id: `${chatId}#${MALLORY}`, chatId, memberDid: MALLORY, role: 'member', addedBy: BOB, joinedAt: Date.now(), joinedSeq: 0, lastReadSeq: 0, muted: false };
    backend.server.write((t) => void t.chatMember.push(listed));
    const refused = await alice.social.chats.send(chatId, { text: 'for two people only' }).catch((e: unknown) => e);
    expect(refused).toMatchObject({ code: 'untrusted' });
    expect(backend.server.tables.chatMessage.length).toBe(before);

    // A new device has nothing to go on but the list, so it does not take the key at all.
    const fresh = await newDevice(backend, BOB);
    const list = watch(fresh.social.chats.messages(chatId).messages);
    await waitFor(fresh.social.chats.messages(chatId).messages, (s) => s.status === 'ready' && s.data.messages.length === 1);
    await new Promise<void>((r) => setTimeout(r, 100));
    expect(list.get().data.messages[0]!.body.kind).toBe('pending');
    expect(fresh.platform.storageData.get(`dogpark.chatKeys.${BOB}`)).toBeUndefined();
    // With the true list, the same key is the one made for the people shown.
    backend.server.write((t) => void (t.chatMember = t.chatMember.filter((m) => m.memberDid !== MALLORY)));
    expect(texts(await messagesOf(fresh, chatId, (m) => m[0]?.body.kind === 'message'))).toEqual(['hello']);
    list.off();
    await alice.social.chats.send(chatId, { text: 'for two people only' });
    expect(texts(await messagesOf(bob, chatId, (m) => m.length === 2))).toEqual(['hello', 'for two people only']);
  });

  test('a chat is never taken back to a key a removed member holds', async () => {
    const { backend, alice, bob, carol } = await setUp({ people: 4 });
    const chatId = await alice.social.chats.createGroup('Morning walkers', [BOB, CAROL]);
    await alice.social.chats.send(chatId, { text: 'epoch 1' });
    await messagesOf(carol, chatId, (m) => m.length === 1);
    await alice.social.chats.removeMember(chatId, CAROL);
    await chatOf(alice, chatId, (c) => c.keyEpoch === 2);
    await chatOf(bob, chatId, (c) => c.keyEpoch === 2);
    const before = backend.server.tables.chatMessage.length;

    backend.server.write((t) => {
      const chat = t.chat.find((x) => x.id === chatId)!;
      chat.keyEpoch = 1;
      chat.keyedEpoch = 1;
    });
    await expect(alice.social.chats.send(chatId, { text: 'after Carol was removed' })).rejects.toMatchObject({ code: 'untrusted' });
    await expect(bob.social.chats.send(chatId, { text: 'me too' })).rejects.toMatchObject({ code: 'untrusted' });
    await expect(alice.social.chats.addMembers(chatId, [DAVE])).rejects.toMatchObject({ code: 'untrusted' });
    expect(backend.server.tables.chatMessage.length).toBe(before);
  });

  test('someone leaving chooses no key: a member who remains supplies the next one', async () => {
    const { backend, alice, bob, carol } = await setUp({ people: 3 });
    const chatId = await alice.social.chats.createGroup('Trail crew', [BOB, CAROL]);
    // Both apps have their chat lists on screen, as an open app does.
    const lists = [watch(alice.social.chats.chats), watch(bob.social.chats.chats)];
    for (const person of [alice, bob, carol]) await chatOf(person, chatId, (c) => c.titleStatus === 'ok');
    await alice.social.chats.send(chatId, { text: 'all three of us' });
    await messagesOf(carol, chatId, (m) => m.length === 1);

    await carol.social.chats.leave(chatId);
    expect(backend.server.calls.find((c) => c.reducer === 'leave_chat')!.args).toEqual({ chatId });
    // Nothing can be sent under the key Carol still holds, and the server says so itself.
    const chat = () => backend.server.tables.chat.find((c) => c.id === chatId)!;
    await until(() => chat().keyEpoch === 3 && chat().keyedEpoch === 3, 'a remaining member to supply the key');
    const rekeys = backend.server.calls.filter((c) => c.reducer === 'rekey_chat');
    expect(rekeys.every((c) => c.did !== CAROL)).toBe(true);
    const keys = backend.server.tables.chatKey.filter((k) => k.chatId === chatId && k.epoch === 3);
    expect(keys.map((k) => k.recipientDid).sort()).toEqual([ALICE, BOB]);
    expect(new Set(keys.map((k) => k.wrappedBy)).size).toBe(1);
    expect(backend.server.tables.chatKey.filter((k) => k.recipientDid === CAROL)).toEqual([]);
    expect(backend.server.tables.chatKey.some((k) => k.chatId === chatId && k.epoch === 2)).toBe(false);

    await alice.social.chats.send(chatId, { text: 'Carol is gone' });
    expect(texts(await messagesOf(bob, chatId, (m) => m.length === 2))).toEqual(['all three of us', 'Carol is gone']);
    await bob.social.chats.send(chatId, { text: 'so she is' });
    expect(texts(await messagesOf(alice, chatId, (m) => m.length === 3))).toEqual(['all three of us', 'Carol is gone', 'so she is']);
    expect((await chatOf(bob, chatId, (c) => c.keyEpoch === 3 && c.titleStatus === 'ok')).title).toBe('Trail crew');
    expect(backend.server.tables.chatMessage.every((m) => m.epoch !== 2)).toBe(true);
    for (const list of lists) list.off();
  });

  test('sending straight after someone leaves supplies the key first', async () => {
    const { backend, alice, bob } = await setUp({ people: 3 });
    const chatId = await alice.social.chats.createGroup('Trail crew', [BOB, CAROL]);
    for (const person of [alice, bob]) await chatOf(person, chatId, (c) => c.titleStatus === 'ok');
    // Carol leaves from a device that is not this test's (no client of hers is open to re-key).
    backend.server.write((t) => {
      const chat = t.chat.find((c) => c.id === chatId)!;
      t.chatMember = t.chatMember.filter((m) => !(m.chatId === chatId && m.memberDid === CAROL));
      t.chatKey = t.chatKey.filter((k) => !(k.chatId === chatId && k.recipientDid === CAROL));
      chat.keyedEpoch = chat.keyEpoch;
      chat.keyEpoch += 1;
    });
    await alice.social.chats.send(chatId, { text: 'right away' });
    const row = backend.server.tables.chatMessage.find((m) => m.chatId === chatId)!;
    expect(row.epoch).toBe(3);
    expect(texts(await messagesOf(bob, chatId, (m) => m.length === 1))).toEqual(['right away']);
  });

  test('a changed encryption key is flagged, refused for new keys, and used once accepted', async () => {
    const { backend, alice, bob } = await setUp({ people: 3 });
    const chatId = await alice.social.chats.openDm(BOB);
    await alice.social.chats.send(chatId, { text: 'one' });
    await messagesOf(bob, chatId, (m) => m.length === 1);
    expect((await chatOf(alice, chatId)).changedKeys).toEqual([]);
    const number = async () => (await waitFor(alice.social.chats.safetyNumberWith(BOB), (s) => s.status === 'ready' && s.data !== null)).data!;
    const first = await number();
    expect(first.keyChanged).toBe(false);

    // Bob starts over with a new key (or the server says he did).
    const oldKey = published(backend, BOB).publicKey;
    await bob.social.e2ee.reset('a completely new passphrase');
    await until(() => published(backend, BOB).publicKey !== oldKey, 'the new key to be published');
    const newKey = published(backend, BOB).publicKey;
    const flagged = await chatOf(alice, chatId, (c) => c.changedKeys.length === 1);
    expect(flagged.changedKeys[0]!.did).toBe(BOB);
    const changed = await waitFor(alice.social.chats.safetyNumberWith(BOB), (s) => s.status === 'ready' && !!s.data?.keyChanged);
    expect(changed.data!.digits).not.toBe(first.digits);

    // Nothing is sealed to the new key until Alice says it is Bob's.
    const refused = await alice.social.chats.createGroup('Walkers', [BOB, CAROL]).catch((e: unknown) => e);
    expect(refused).toMatchObject({ code: 'keyChanged' });
    expect((refused as Error).message).toContain('Bob');
    expect(backend.server.tables.chat.length).toBe(1);

    // She compares numbers with him and accepts. The chats they share get a key sealed to it.
    await alice.social.e2ee.acceptKey(BOB, newKey);
    await until(() => backend.server.tables.chat.find((c) => c.id === chatId)!.keyEpoch === 2, 'the chat to be re-keyed');
    expect((await chatOf(alice, chatId, (c) => c.changedKeys.length === 0)).keyEpoch).toBe(2);
    expect((await number()).keyChanged).toBe(false);
    await alice.social.chats.send(chatId, { text: 'two' });
    // Bob's new key reads what follows. What came before was sealed to the key he gave up: the
    // device he was using still shows what it had already read, and no other device of his can.
    expect(texts(await messagesOf(bob, chatId, (m) => m.length === 2 && m[1]!.body.kind === 'message'))).toEqual(['one', 'two']);
    const fresh = await newDevice(backend, BOB, 'a completely new passphrase');
    expect(texts(await messagesOf(fresh, chatId, (m) => m.length === 2 && m[1]!.body.kind === 'message'))).toEqual(['(corrupt)', 'two']);
    await bob.social.chats.send(chatId, { text: 'three' });
    expect(texts(await messagesOf(alice, chatId, (m) => m.length === 3))).toEqual(['one', 'two', 'three']);
    await alice.social.chats.createGroup('Walkers', [BOB, CAROL]);
  });

  test('a key forged for an old epoch by someone who had left by then opens nothing', async () => {
    const { backend, alice, bob, carol, dave } = await setUp({ people: 4 });
    const chatId = await alice.social.chats.createGroup('Morning walkers', [BOB, CAROL]);
    await alice.social.chats.send(chatId, { text: 'one' });
    await messagesOf(carol, chatId, (m) => m.length === 1);
    // What Carol takes with her: the first epoch's key.
    const c = crypto();
    const carolRow = backend.server.tables.chatKey.find((k) => k.chatId === chatId && k.recipientDid === CAROL && k.epoch === 1)!;
    const first = c.unwrap(carolRow.wrappedKey, identityOf(carol), published(backend, ALICE), { chatId, epoch: 1 });
    await alice.social.chats.removeMember(chatId, CAROL);
    await alice.social.chats.send(chatId, { text: 'two, without carol' });
    // Bob reads along on his phone, which keeps each key it opens.
    await messagesOf(bob, chatId, (m) => m.length === 2 && m[1]!.body.kind === 'message');
    await alice.social.chats.addMembers(chatId, [DAVE]);
    await alice.social.chats.send(chatId, { text: 'three, with dave' });
    await messagesOf(dave, chatId, (m) => m.length === 1);

    // With the server's help she replaces Bob's copy of the second epoch's key with one of her own,
    // properly linked to the first, and writes a message under it in Alice's name.
    const forgedKey = c.newChatKey();
    const [forged] = c.wrapForMembers(forgedKey, identityOf(carol), [published(backend, BOB)], { chatId, epoch: 2 }, first.key);
    const lie = c.encryptMessage({ v: 1, text: 'meet me behind the shed' }, forgedKey, { chatId, epoch: 2, senderDid: ALICE });
    backend.server.write((t) => {
      const row = t.chatKey.find((k) => k.chatId === chatId && k.recipientDid === BOB && k.epoch === 2)!;
      row.wrappedKey = forged!.wrappedKey;
      row.wrappedBy = CAROL;
      const chat = t.chat.find((x) => x.id === chatId)!;
      const seq = backend.server.nextSeq(`chat:${chatId}`);
      chat.messageSeq = seq;
      t.chatMessage.push({ id: `${chatId}#${seq}`, chatId, seq, senderDid: ALICE, epoch: 2, nonce: lie.nonce, ciphertext: lie.ciphertext, createdAt: Date.now(), deleted: false });
    });

    // Bob's phone opened the real key when it was new and keeps to it.
    const onBobs = texts(await messagesOf(bob, chatId, (m) => m.length === 4));
    expect(onBobs).toEqual(['one', 'two, without carol', 'three, with dave', '(corrupt)']);
    // A new device of his starts from the current key, and only that key can vouch for the one
    // before it. The forgery is refused, and with it everything it would have vouched for.
    const fresh = await newDevice(backend, BOB);
    const onFresh = texts(await messagesOf(fresh, chatId, (m) => m.length === 4 && m[2]!.body.kind === 'message'));
    expect(onFresh).toEqual(['(corrupt)', '(corrupt)', 'three, with dave', '(corrupt)']);
  });
});

/** The same person on a device that has only their passphrase. */
async function newDevice(backend: FakeBackend, did: string, passphrase = PASS): Promise<FakePerson> {
  const device = backend.person(did, crypto());
  await device.social.init();
  await waitFor(device.social.e2ee.state, (s) => s.status === 'locked');
  await device.social.e2ee.unlock(passphrase);
  await waitFor(device.social.e2ee.state, (s) => s.status === 'ready');
  return device;
}

function identityPublic(person: FakePerson, c: ReturnType<typeof crypto>): PublicIdentity {
  return { did: person.did, publicKey: c.publicKeyOf(identityOf(person).secretKey) };
}

async function waitForHeld(backend: FakeBackend, count: number): Promise<void> {
  for (let i = 0; i < 200 && backend.server.heldCalls.length < count; i++) await tick();
  expect(backend.server.heldCalls.length).toBe(count);
}
