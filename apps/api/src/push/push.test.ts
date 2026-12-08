/** Push delivery with fake transports, the device routes, and payload content for each kind. */

import { describe, expect, test } from 'bun:test';
import { NSID, recordUri } from '@dogpark/shared';
import type { NotificationRow, PushDeviceRow } from '@dogpark/stdb';
import type { Deps } from '../context.ts';
import { fakeAuth, fakeIndex, mount, testConfig, testDeps, type FakeIndex } from '../media/fakes.ts';
import { createPushRoutes, isAllowedPushEndpoint, MAX_DEVICES_PER_PERSON } from './routes.ts';
import { createPushService, type PushTransports } from './service.ts';
import type { DeliveryResult, PushMessage, PushTransport } from './transports.ts';

const SAM = 'did:plc:sam';
const BEA = 'did:plc:bea';
const CAL = 'did:plc:cal';
const DEE = 'did:plc:dee';
const GROUP = 'did:plc:group';
const APNS_TOKEN = 'a'.repeat(64);
const FCM_TOKEN = 'fcm-token:APA91bHun4MxP5egoKMwt2KZFBaFUH';
const WEB_TOKEN = JSON.stringify({
  endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
  keys: { p256dh: 'B'.repeat(87), auth: 'c'.repeat(22) },
});

interface Sent {
  transport: string;
  token: string;
  message: PushMessage;
}

function fakeTransport(name: string, log: Sent[], answer: (token: string, n: number) => DeliveryResult = () => ({ ok: true })): PushTransport {
  let n = 0;
  return {
    async send(token, message) {
      log.push({ transport: name, token, message });
      return answer(token, n++);
    },
  };
}

async function until(check: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await Bun.sleep(2);
  }
}

function device(did: string, platform: string, token: string): PushDeviceRow {
  return { id: `${platform}:${token.slice(0, 12)}:${did}`, did, platform, token, createdAt: 0, lastSeenAt: 0 };
}

function setup(transports: (log: Sent[]) => PushTransports, collapseMs = 30) {
  const index = fakeIndex();
  index.addUser(SAM, 'Sam');
  index.addUser(BEA, 'Bea');
  index.addUser(CAL, '');
  index.addGroup(GROUP, 'Corgi Club', 'private');
  index.groups.get(GROUP)!.handle = 'corgis.groups.dogpark.space';
  const sent: Sent[] = [];
  const deps = { ...testDeps(index), media: {} as Deps['media'] };
  const service = createPushService(deps, { transports: transports(sent), collapseMs, sleep: async () => {} });
  service.start();
  return { index, sent, service };
}

const allTransports = (log: Sent[]): PushTransports => ({
  web: fakeTransport('web', log),
  fcm: fakeTransport('fcm', log),
  apns: fakeTransport('apns', log),
});

let nextId = 1n;
function notification(index: FakeIndex, patch: Partial<NotificationRow>): void {
  index.emitNotification({
    id: nextId++, recipientDid: BEA, kind: 'mention', actorDid: SAM, groupDid: GROUP, subjectUri: '', preview: '', createdAt: 0, readAt: 0, postUri: '', ...patch,
  });
}

describe('delivery', () => {
  test('routes each device to its platform transport', async () => {
    const { index, sent, service } = setup(allTransports);
    for (const d of [device(BEA, 'web', WEB_TOKEN), device(BEA, 'android', FCM_TOKEN), device(BEA, 'ios', APNS_TOKEN), device(BEA, 'ios', `ios-${FCM_TOKEN}`)]) {
      index.devices.set(d.id, d);
    }
    notification(index, { kind: 'joinApproved' });
    await until(() => sent.length === 4);
    expect(sent.map((s) => `${s.transport}:${s.token.slice(0, 4)}`).sort()).toEqual(['apns:aaaa', 'fcm:fcm-', 'fcm:ios-', 'web:{"en'].sort());
    service.stop();
  });

  test('a disabled channel is skipped without error', async () => {
    const { index, sent, service } = setup((log) => ({ web: fakeTransport('web', log) }));
    index.devices.set('a', device(BEA, 'android', FCM_TOKEN));
    index.devices.set('i', device(BEA, 'ios', APNS_TOKEN));
    index.devices.set('w', device(BEA, 'web', WEB_TOKEN));
    notification(index, { kind: 'joinApproved' });
    await until(() => sent.length === 1);
    await Bun.sleep(20);
    expect(sent.map((s) => s.transport)).toEqual(['web']);
    expect(index.devices.size).toBe(3);
    service.stop();
  });

  test('a device whose token is gone is removed; others stay', async () => {
    const { index, sent, service } = setup((log) => ({
      fcm: fakeTransport('fcm', log, (token) => (token.startsWith('dead') ? { ok: false, gone: true, retryable: false, reason: 'UNREGISTERED' } : { ok: true })),
    }));
    index.devices.set('dead', { ...device(BEA, 'android', `dead-${FCM_TOKEN}`), id: 'dead' });
    index.devices.set('live', { ...device(BEA, 'android', FCM_TOKEN), id: 'live' });
    notification(index, { kind: 'joinApproved' });
    await until(() => !index.devices.has('dead'));
    expect(index.devices.has('live')).toBe(true);
    expect(sent).toHaveLength(2);
    service.stop();
  });

  test('transient failures are retried, then given up on without crashing', async () => {
    let calls = 0;
    const { index, service } = setup(() => ({
      fcm: {
        async send() {
          calls++;
          if (calls === 1) throw new Error('socket hang up');
          return { ok: false, gone: false, retryable: true, reason: '503' };
        },
      },
    }));
    index.devices.set('d', device(BEA, 'android', FCM_TOKEN));
    notification(index, { kind: 'joinApproved' });
    await until(() => calls === 3);
    await Bun.sleep(20);
    expect(calls).toBe(3);
    expect(index.devices.has('d')).toBe(true);
    service.stop();
  });

  test('stop() unsubscribes', async () => {
    const { index, sent, service } = setup(allTransports);
    index.devices.set('w', device(BEA, 'web', WEB_TOKEN));
    service.stop();
    notification(index, { kind: 'joinApproved' });
    await Bun.sleep(20);
    expect(sent).toHaveLength(0);
  });
});

describe('content', () => {
  const post = recordUri({ authority: GROUP, type: NSID.boardSpace, skey: 'self', repo: SAM, collection: NSID.post, rkey: '3kpost' });
  const message = recordUri({ authority: GROUP, type: NSID.channelSpace, skey: '3kchan', repo: SAM, collection: NSID.message, rkey: '3kmsg' });
  const event = recordUri({ authority: GROUP, type: NSID.eventsSpace, skey: 'self', repo: GROUP, collection: NSID.event, rkey: '3kevent' });
  const g = '/g/corgis.groups.dogpark.space';
  const cases: [Partial<NotificationRow>, Partial<PushMessage>][] = [
    [{ kind: 'mention', subjectUri: post, preview: 'hey @bea look' }, { title: 'Sam mentioned you', body: 'hey @bea look', url: `${g}/posts/did%3Aplc%3Asam/3kpost` }],
    [{ kind: 'mention', subjectUri: message, preview: '' }, { title: 'Sam mentioned you', body: 'In Corgi Club', url: `${g}/channels/3kchan` }],
    [{ kind: 'comment', subjectUri: post, preview: 'So cute' }, { title: 'Sam commented on your post', body: 'So cute' }],
    [{ kind: 'reply', subjectUri: post, preview: 'Agreed' }, { title: 'Sam replied to your comment' }],
    [{ kind: 'joinRequest', preview: '' }, { title: 'Sam asked to join Corgi Club', url: `${g}/admin/requests` }],
    [{ kind: 'joinApproved' }, { title: "You're in Corgi Club", url: g }],
    [{ kind: 'invite', actorDid: CAL }, { title: `@${CAL.slice(-6)}.test invited you to Corgi Club`, url: g }],
    [{ kind: 'roleChanged', preview: 'You are now a Moderator' }, { title: 'Your role in Corgi Club changed', body: 'You are now a Moderator' }],
    [{ kind: 'eventCreated', subjectUri: event, preview: 'Beach day' }, { title: 'New event in Corgi Club', body: 'Beach day', url: `${g}/events/3kevent` }],
    [{ kind: 'eventRsvpDecision', subjectUri: event, preview: 'You are going' }, { url: `${g}/events/3kevent` }],
    [{ kind: 'eventReminder', subjectUri: event, preview: 'Beach day starts in 1 hour' }, { title: 'Coming up in Corgi Club', url: `${g}/events/3kevent` }],
    [{ kind: 'post', subjectUri: post, preview: 'New pup!' }, { title: 'Sam posted in Corgi Club', body: 'New pup!', url: `${g}/posts/did%3Aplc%3Asam/3kpost` }],
    [{ kind: 'eventUpdated', subjectUri: event, preview: 'Beach day' }, { title: 'An event in Corgi Club changed', body: 'Beach day', url: `${g}/events/3kevent` }],
    [{ kind: 'eventCancelled', subjectUri: event, preview: 'Beach day' }, { title: 'Cancelled: an event in Corgi Club', url: `${g}/events/3kevent` }],
    [{ kind: 'eventRsvp', subjectUri: event, preview: 'Going: Beach day' }, { title: 'Sam replied to your event', body: 'Going: Beach day', url: `${g}/events/3kevent` }],
    [{ kind: 'chatAdded', groupDid: '', subjectUri: 'chat-9' }, { title: 'Sam added you to a chat', body: '', url: '/chats/chat-9' }],
    [{ kind: 'mention', actorDid: 'did:plc:unknown' }, { title: 'Someone mentioned you' }],
  ];

  for (const [row, expected] of cases) {
    test(`${row.kind}${row.actorDid ? ` by ${row.actorDid}` : ''}${row.subjectUri ? ` on ${row.subjectUri.split('/')[4] ?? row.subjectUri}` : ''}`, async () => {
      const { index, sent, service } = setup(allTransports);
      index.devices.set('w', device(BEA, 'web', WEB_TOKEN));
      notification(index, row);
      await until(() => sent.length === 1);
      expect(sent[0]!.message).toMatchObject(expected);
      service.stop();
    });
  }

  test('a chatMessage notification is not pushed twice (chat pushes come from the chat stream)', async () => {
    const { index, sent, service } = setup(allTransports);
    index.devices.set('w', device(BEA, 'web', WEB_TOKEN));
    notification(index, { kind: 'chatMessage', subjectUri: 'chat-1' });
    await Bun.sleep(20);
    expect(sent).toHaveLength(0);
    service.stop();
  });
});

describe('chat messages', () => {
  const CHAT = 'chat-1';
  const SECRET = 'c2VjcmV0LWNpcGhlcnRleHQ';
  const chatRow = (seq: number, sender = SAM) => ({
    id: `${CHAT}#${seq}`, chatId: CHAT, seq, senderDid: sender, epoch: 1, nonce: 'bm9uY2U', ciphertext: SECRET, createdAt: 0, deleted: false,
  });

  function chatSetup() {
    const ctx = setup(allTransports, 40);
    ctx.index.addChatMember(CHAT, SAM);
    ctx.index.addChatMember(CHAT, BEA);
    ctx.index.addChatMember(CHAT, CAL, true);
    ctx.index.addChatMember(CHAT, DEE);
    for (const did of [SAM, BEA, CAL, DEE]) ctx.index.devices.set(did, device(did, 'web', WEB_TOKEN.replace('abc', did)));
    return ctx;
  }

  test('goes to every member but the sender and anyone muted, and carries no content', async () => {
    const { index, sent, service } = chatSetup();
    index.emitChatMessage(chatRow(1));
    await until(() => sent.length === 2);
    await Bun.sleep(10);
    expect(sent.map((s) => s.token.includes(BEA) || s.token.includes(DEE))).toEqual([true, true]);
    expect(sent.some((s) => s.token.includes(SAM) || s.token.includes(CAL))).toBe(false);
    for (const s of sent) {
      expect(s.message).toEqual({ title: 'New message from Sam', body: '', url: '/chats/chat-1', tag: 'chat:chat-1' });
      expect(JSON.stringify(s.message)).not.toContain(SECRET);
    }
    service.stop();
  });

  test('a burst becomes one push now and one summary when the window closes', async () => {
    const { index, sent, service } = chatSetup();
    for (const did of [DEE, SAM]) index.devices.delete(did);
    index.emitChatMessage(chatRow(1));
    index.emitChatMessage(chatRow(2));
    index.emitChatMessage(chatRow(3, DEE));
    index.emitChatMessage(chatRow(4));
    await until(() => sent.length === 1);
    await Bun.sleep(15);
    expect(sent).toHaveLength(1);
    await until(() => sent.length === 2, 500);
    expect(sent[1]!.message.title).toBe('3 new messages from Sam and others');
    expect(sent[1]!.message.body).toBe('');
    // A quiet window afterwards sends nothing more.
    await Bun.sleep(100);
    expect(sent).toHaveLength(2);
    service.stop();
  });

  test('a chat muted for a while, or with pushes off, is not pushed; showSender false names nobody', async () => {
    const { index, sent, service } = chatSetup();
    index.notifySettings.set(`${BEA}#chat#${CHAT}`, JSON.stringify({ mutedUntil: Date.now() + 60_000 }));
    index.notifySettings.set(`${DEE}#chat#${CHAT}`, JSON.stringify({ push: false }));
    index.emitChatMessage(chatRow(1));
    await Bun.sleep(20);
    expect(sent).toHaveLength(0);
    // A mute that has run out no longer counts.
    index.notifySettings.set(`${BEA}#chat#${CHAT}`, JSON.stringify({ mutedUntil: Date.now() - 1, showSender: false }));
    index.emitChatMessage(chatRow(2));
    await until(() => sent.length === 1);
    expect(sent[0]!.token).toContain(BEA);
    expect(sent[0]!.message).toEqual({ title: 'New message', body: '', url: '/chats/chat-1', tag: 'chat:chat-1' });
    service.stop();
  });

  test('the burst follow-up follows the settings as they are when it goes', async () => {
    const { index, sent, service } = chatSetup();
    index.devices.delete(DEE);
    index.notifySettings.set(`${BEA}#chat#${CHAT}`, JSON.stringify({ showSender: false }));
    index.emitChatMessage(chatRow(1));
    index.emitChatMessage(chatRow(2));
    await until(() => sent.length === 1);
    await until(() => sent.length === 2, 500);
    expect(sent[1]!.message.title).toBe('New message');
    // Muted for a while during the next burst: the follow-up stays quiet.
    index.emitChatMessage(chatRow(3));
    index.notifySettings.set(`${BEA}#chat#${CHAT}`, JSON.stringify({ mutedUntil: Date.now() + 60_000 }));
    await Bun.sleep(120);
    expect(sent).toHaveLength(2);
    service.stop();
  });

  test('deleted messages push nothing', async () => {
    const { index, sent, service } = chatSetup();
    index.emitChatMessage({ ...chatRow(1), deleted: true, ciphertext: '' });
    await Bun.sleep(20);
    expect(sent).toHaveLength(0);
    service.stop();
  });
});

describe('device routes', () => {
  function routes() {
    const index = fakeIndex();
    const base = testDeps(index, testConfig((c) => {
      c.push.vapidPublicKey = 'BPublicKey';
      c.push.vapidPrivateKey = 'private';
    }));
    const app = mount(createPushRoutes({ ...base, media: {} as Deps['media'] }, fakeAuth));
    const call = (method: string, path: string, did: string, body?: unknown) =>
      app.request(path, { method, headers: { 'x-test-did': did, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { index, call, base };
  }

  test('config exposes only the public VAPID key', async () => {
    const { call } = routes();
    expect(await (await call('GET', '/api/push/config', BEA)).json()).toEqual({ vapidPublicKey: 'BPublicKey' });
  });

  test('registers devices keyed by the SHA-256 of the token, and validates them', async () => {
    const { index, call, base } = routes();
    expect((await call('POST', '/api/push/devices', BEA, { platform: 'web', token: WEB_TOKEN })).status).toBe(200);
    const id = base.secrets.hash(WEB_TOKEN);
    expect(index.devices.get(id)).toMatchObject({ did: BEA, platform: 'web' });
    expect(id).toMatch(/^[0-9a-f]{64}$/);

    const evil = JSON.stringify({ endpoint: 'http://169.254.169.254/latest', keys: { p256dh: 'B'.repeat(87), auth: 'c'.repeat(22) } });
    expect((await call('POST', '/api/push/devices', BEA, { platform: 'web', token: evil })).status).toBe(400);
    expect((await call('POST', '/api/push/devices', BEA, { platform: 'pager', token: FCM_TOKEN })).status).toBe(400);
    expect((await call('POST', '/api/push/devices', BEA, { platform: 'ios', token: '../../etc' })).status).toBe(400);
    expect(isAllowedPushEndpoint('https://web.push.apple.com/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com.evil.test/abc')).toBe(false);
  });

  test('caps devices per person, dropping the least recently seen', async () => {
    const { index, call } = routes();
    for (let i = 0; i < MAX_DEVICES_PER_PERSON + 3; i++) {
      await call('POST', '/api/push/devices', BEA, { platform: 'android', token: `${FCM_TOKEN}-${i}` });
      await Bun.sleep(2);
    }
    const mine = index.listPushDevices(BEA);
    expect(mine).toHaveLength(MAX_DEVICES_PER_PERSON);
    expect(mine.some((d) => d.token.endsWith('-0'))).toBe(false);
    expect(mine.some((d) => d.token.endsWith(`-${MAX_DEVICES_PER_PERSON + 2}`))).toBe(true);
  });

  test('removes only the caller’s own device', async () => {
    const { index, call } = routes();
    await call('POST', '/api/push/devices', BEA, { platform: 'android', token: FCM_TOKEN });
    await call('DELETE', `/api/push/devices?token=${encodeURIComponent(FCM_TOKEN)}`, SAM);
    expect(index.devices.size).toBe(1);
    await call('DELETE', `/api/push/devices?token=${encodeURIComponent(FCM_TOKEN)}`, BEA);
    expect(index.devices.size).toBe(0);
  });
});
