/** Push delivery with fake transports, the device routes, and payload content for each kind. */

import { describe, expect, test } from 'bun:test';
import { NSID, recordUri } from '@dogpark/shared';
import type { NotificationRow, PushDeviceRow } from '@dogpark/index';
import type { Deps } from '../context.ts';
import { fakeAuth, fakeIndex, mount, testConfig, testDeps, type FakeIndex } from '../media/fakes.ts';
import { createPushRoutes, isAllowedPushEndpoint, MAX_DEVICES_PER_PERSON } from './routes.ts';
import { createPushService, type PushTransports } from './service.ts';
import type { FakeCommunities } from '../testing/fake-communities.ts';
import type { DeliveryResult, PushMessage, PushTransport } from './transports.ts';

const SAM = 'did:plc:sam';
const BEA = 'did:plc:bea';
const CAL = 'did:plc:cal';
const DEE = 'did:plc:dee';
const GROUP = 'did:plc:group';
/** A browser's push subscription, as it registers it. Each `id` is a different subscription. */
const webToken = (id: string) =>
  JSON.stringify({
    endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
    keys: { p256dh: 'B'.repeat(87), auth: 'c'.repeat(22) },
  });
const WEB_TOKEN = webToken('abc');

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

/** The community `GROUP` belongs to, where devices register unless a test says otherwise. */
const HOME = 'home';

function device(did: string, platform: string, token: string, communityId = HOME, lastSeenAt = 0): PushDeviceRow {
  return { id: `${platform}:${token.slice(0, 12)}:${did}:${communityId}`, did, platform, token, communityId, createdAt: 0, lastSeenAt };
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
  const communities = deps.communities as FakeCommunities;
  for (const id of [HOME, 'b', 'c']) communities.add({ id, name: `Park ${id}` });
  void communities.claimGroup(HOME, GROUP);
  const service = createPushService(deps, { transports: transports(sent), collapseMs, sleep: async () => {} });
  service.start();
  return { index, sent, service, communities };
}

const allTransports = (log: Sent[]): PushTransports => ({
  web: fakeTransport('web', log),
});

let nextId = 1n;
function notification(index: FakeIndex, patch: Partial<NotificationRow>): void {
  index.emitNotification({
    id: nextId++, recipientDid: BEA, kind: 'mention', actorDid: SAM, groupDid: GROUP, subjectUri: '', preview: '', createdAt: 0, readAt: 0, postUri: '', ...patch,
  });
}

describe('delivery', () => {
  test('a disabled channel is skipped without error', async () => {
    const { index, sent, service } = setup(() => ({}));
    index.devices.set('w', device(BEA, 'web', WEB_TOKEN));
    notification(index, { kind: 'joinApproved' });
    await Bun.sleep(20);
    expect(sent).toEqual([]);
    expect(index.devices.size).toBe(1);
    service.stop();
  });

  test('a device whose token is gone is removed; others stay', async () => {
    const { index, sent, service } = setup((log) => ({
      web: fakeTransport('web', log, (token) => (token.includes('/send/dead') ? { ok: false, gone: true, retryable: false, reason: '410' } : { ok: true })),
    }));
    index.devices.set('dead', { ...device(BEA, 'web', webToken('dead')), id: 'dead' });
    index.devices.set('live', { ...device(BEA, 'web', webToken('live')), id: 'live' });
    notification(index, { kind: 'joinApproved' });
    await until(() => !index.devices.has('dead'));
    expect(index.devices.has('live')).toBe(true);
    expect(sent).toHaveLength(2);
    service.stop();
  });

  test('transient failures are retried, then given up on without crashing', async () => {
    let calls = 0;
    const { index, service } = setup(() => ({
      web: {
        async send() {
          calls++;
          if (calls === 1) throw new Error('socket hang up');
          return { ok: false, gone: false, retryable: true, reason: '503' };
        },
      },
    }));
    index.devices.set('d', device(BEA, 'web', WEB_TOKEN));
    notification(index, { kind: 'joinApproved' });
    await until(() => calls === 3);
    await Bun.sleep(20);
    expect(calls).toBe(3);
    expect(index.devices.has('d')).toBe(true);
    service.stop();
  });

  test('signing out everywhere forgets every device of that person, and nothing more reaches them', async () => {
    const { index, sent, service } = setup(allTransports);
    index.devices.set('laptop', { ...device(BEA, 'web', webToken('laptop')), id: 'laptop' });
    index.devices.set('phone', { ...device(BEA, 'web', webToken('phone')), id: 'phone' });
    index.devices.set('sams', { ...device(SAM, 'web', webToken('sams')), id: 'sams' });
    expect(await service.forgetDevicesOf(BEA)).toBe(2);
    expect([...index.devices.keys()]).toEqual(['sams']);
    notification(index, { kind: 'joinApproved' });
    notification(index, { kind: 'joinApproved', recipientDid: SAM });
    await until(() => sent.length === 1);
    await Bun.sleep(20);
    expect(sent.map((s) => s.token)).toEqual([webToken('sams')]);
    // Nothing left is nothing to do.
    expect(await service.forgetDevicesOf(BEA)).toBe(0);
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
  // Where each kind opens: these paths mirror the app's `paths.ts`.
  const cases: [Partial<NotificationRow>, Partial<PushMessage>][] = [
    [{ kind: 'mention', subjectUri: post, preview: 'hey @bea look' }, { title: 'Sam mentioned you', body: 'hey @bea look', url: `${g}/posts/did%3Aplc%3Asam/3kpost` }],
    [{ kind: 'mention', subjectUri: message, preview: '' }, { url: `${g}/channels/3kchan` }],
    [{ kind: 'joinRequest', preview: '' }, { url: `${g}/admin/requests` }],
    [{ kind: 'invite', actorDid: CAL }, { url: g }],
    [{ kind: 'eventReminder', subjectUri: event, preview: 'Beach day starts in 1 hour' }, { url: `${g}/events/3kevent` }],
    [{ kind: 'chatAdded', groupDid: '', subjectUri: 'chat-9' }, { body: '', url: '/chats/chat-9' }],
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

describe('which community a push comes from', () => {
  const tokens = (sent: Sent[]) => sent.map((x) => x.token).sort();

  test('a group’s push goes to the devices in its own community, named for it, never also elsewhere', async () => {
    const { index, sent, service, communities } = setup(allTransports);
    await communities.addGroup('b', BEA, GROUP);
    index.devices.set('h1', device(BEA, 'web', webToken('h1')));
    index.devices.set('h2', device(BEA, 'web', webToken('h2')));
    index.devices.set('b', device(BEA, 'web', webToken('b'), 'b', 99));
    notification(index, { kind: 'post' });
    await until(() => sent.length === 2);
    await Bun.sleep(10);
    expect(tokens(sent)).toEqual([webToken('h1'), webToken('h2')].sort());
    expect(sent[0]!.message.community).toEqual({ name: 'Park home', icon: '/icons/192.png?v=0' });
    service.stop();
  });

  test('with no device in its community, to the one app they added it to that they used last; else nowhere', async () => {
    const { index, sent, service, communities } = setup(allTransports);
    index.devices.set('b', device(BEA, 'web', webToken('b'), 'b', 5));
    index.devices.set('c', device(BEA, 'web', webToken('c'), 'c', 9));
    notification(index, { kind: 'post' });
    await Bun.sleep(20);
    expect(sent).toHaveLength(0);
    await communities.addGroup('b', BEA, GROUP);
    await communities.addGroup('c', BEA, GROUP);
    notification(index, { kind: 'post' });
    await until(() => sent.length === 1);
    await Bun.sleep(10);
    expect(tokens(sent)).toEqual([webToken('c')]);
    expect(sent[0]!.message.community?.name).toBe('Park c');
    service.stop();
  });

  test('a chat goes to the community they used last', async () => {
    const { index, sent, service } = setup(allTransports);
    index.devices.set('h', device(BEA, 'web', webToken('h'), HOME, 1));
    index.devices.set('b', device(BEA, 'web', webToken('b'), 'b', 7));
    index.addChatMember('chat-x', SAM);
    index.addChatMember('chat-x', BEA);
    index.emitChatMessage({ id: 'chat-x#1', chatId: 'chat-x', seq: 1, senderDid: SAM, epoch: 1, nonce: 'bm9uY2U', ciphertext: 'eA', createdAt: 0, deleted: false });
    await until(() => sent.length === 1);
    expect(tokens(sent)).toEqual([webToken('b')]);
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
      expect(s.message).toEqual({ title: 'New message from Sam', body: '', url: '/chats/chat-1', tag: 'chat:chat-1', community: { name: 'Park home', icon: '/icons/192.png?v=0' } });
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
    expect(sent[0]!.message).toMatchObject({ title: 'New message', body: '', url: '/chats/chat-1', tag: 'chat:chat-1' });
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
    expect((await call('POST', '/api/push/devices', BEA, { platform: 'pager', token: WEB_TOKEN })).status).toBe(400);
    // Phone apps' tokens are not taken: Web Push is the only kind.
    expect((await call('POST', '/api/push/devices', BEA, { platform: 'ios', token: 'a'.repeat(64) })).status).toBe(400);
    expect(isAllowedPushEndpoint('https://web.push.apple.com/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com.evil.test/abc')).toBe(false);
  });

  test('caps devices per person, dropping the least recently seen', async () => {
    const { index, call } = routes();
    for (let i = 0; i < MAX_DEVICES_PER_PERSON + 3; i++) {
      await call('POST', '/api/push/devices', BEA, { platform: 'web', token: webToken(`device-${i}`) });
      await Bun.sleep(2);
    }
    const mine = index.listPushDevices(BEA);
    expect(mine).toHaveLength(MAX_DEVICES_PER_PERSON);
    expect(mine.some((d) => d.token === webToken('device-0'))).toBe(false);
    expect(mine.some((d) => d.token === webToken(`device-${MAX_DEVICES_PER_PERSON + 2}`))).toBe(true);
  });

  test('removes only the caller’s own device', async () => {
    const { index, call } = routes();
    await call('POST', '/api/push/devices', BEA, { platform: 'web', token: WEB_TOKEN });
    await call('DELETE', `/api/push/devices?token=${encodeURIComponent(WEB_TOKEN)}`, SAM);
    expect(index.devices.size).toBe(1);
    await call('DELETE', `/api/push/devices?token=${encodeURIComponent(WEB_TOKEN)}`, BEA);
    expect(index.devices.size).toBe(0);
  });
});
