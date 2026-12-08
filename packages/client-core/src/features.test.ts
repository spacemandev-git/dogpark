/** The viewer's powers, channel unread counts, notifications, session behaviour and media helpers. */

import { describe, expect, test } from 'bun:test';
import { signInChallenge } from '@dogpark/crypto';
import { POWER_PERMISSIONS } from '@dogpark/shared';
import type { ChannelRow, GroupRow, RoleRow } from '@dogpark/stdb';
import { createChatCrypto } from './chat/crypto-adapter.ts';
import { computeViewer, groupView, roleView, type GroupDetail } from './groups.ts';
import { groupChannels, unreadCount, type ChannelGroup } from './channels.ts';
import type { Loadable } from './live.ts';
import { FakeBackend, API_BASE } from './testing/fake-backend.ts';
import { fakeFile } from './testing/fake-platform.ts';
import { tick } from './live.test.ts';

const ME = 'did:plc:me';
const OTHER = 'did:plc:other';
const G = 'did:plc:group';

function role(roleId: string, extra: Partial<RoleRow> = {}): RoleRow {
  return { id: `${G}#${roleId}`, groupDid: G, roleId, name: roleId, description: '', color: 'green', emoji: '', powers: '[]', permissions: '[]', canAssign: '[]', isDefault: false, isBot: false, position: 0, ...extra };
}

describe('viewer powers', () => {
  const roles = [
    role('member', { isDefault: true, position: 9 }),
    role('mod', { powers: '["moderate"]', canAssign: '["member"]', position: 2 }),
    // A role another app made: no `powers` column, only raw permission strings.
    role('events', { permissions: JSON.stringify(POWER_PERMISSIONS.manageEvents), position: 3 }),
    role('dogpark-app', { isBot: true, canAssign: '["*"]', powers: '["manageGroup"]' }),
  ].map(roleView);

  test('are the union of the powers of my roles, from the powers column or permission strings', () => {
    const v = computeViewer({ group: null, roles, membership: { roleIds: ['member', 'mod', 'events'] }, invited: false, requested: false, location: null });
    expect(v.status).toBe('member');
    expect(v.powers).toEqual(['moderate', 'manageEvents']);
    expect(v.can.moderate).toBe(true);
    expect(v.can.manageGroup).toBe(false);
    expect(v.assignableRoles).toEqual(['member']);
    expect(v.posting.allowed).toBe(true);
  });

  test('a wildcard canAssign covers every role but the bot role', () => {
    const v = computeViewer({ group: null, roles: [...roles, roleView(role('admin', { canAssign: '["*"]' }))], membership: { roleIds: ['admin'] }, invited: false, requested: false, location: null });
    expect(v.assignableRoles).toEqual(['admin', 'events', 'member', 'mod']);
  });

  test('a group area makes members outside it read-only, but not those who manage the group', () => {
    const area = { center: { latitude: 45.5152, longitude: -122.6784 }, radiusMeters: 8047, unit: 'mi' as const };
    const group = { ...groupView({ did: 'did:plc:g', handle: 'g', name: 'G', description: '', avatarUrl: '', bannerUrl: '', visibility: 'private', joinPolicy: 'open', listed: true, zipMode: 'off', zipList: '[]', memberCount: 1, postSeq: 0, createdAt: 1, updatedAt: 1, area: '' }), area };
    const admin = roleView(role('admin', { powers: '["manageGroup"]' }));
    const away = { latitude: 47.6, longitude: -122.33 };
    const standing = (roleIds: string[], location: { latitude: number; longitude: number } | null) =>
      computeViewer({ group, roles: [...roles, admin], membership: { roleIds }, invited: false, requested: false, location }).posting;
    expect(standing(['member'], { latitude: 45.52, longitude: -122.68 })).toEqual({ allowed: true, reason: null, message: null });
    expect(standing(['member'], away)).toMatchObject({ allowed: false, reason: 'outsideArea' });
    expect(standing(['member'], null)).toMatchObject({ allowed: false, reason: 'noLocation' });
    expect(standing(['member', 'admin'], away).allowed).toBe(true);
  });

  test('a non-member has no powers and cannot post; pending and invited are told apart', () => {
    expect(computeViewer({ group: null, roles, membership: null, invited: true, requested: false, location: null })).toMatchObject({ status: 'invited', powers: [], posting: { allowed: false, reason: 'notMember' } });
    expect(computeViewer({ group: null, roles, membership: null, invited: true, requested: true, location: null }).status).toBe('pending');
  });

  test('the group store joins roles, members (bot hidden) and my powers live', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    backend.addUser(OTHER, 'other.test', 'Other');
    backend.addUser('did:plc:bot', 'bot.test', 'Dog Park');
    backend.server.write((t) => {
      t.group.push({ did: G, handle: 'g.groups.test', name: 'Dogs', description: '', avatarUrl: '', bannerUrl: '', visibility: 'private', joinPolicy: 'approval', listed: true, zipMode: 'off', zipList: '[]', memberCount: 3, postSeq: 0, createdAt: 1, updatedAt: 1, area: '' });
      t.role.push(role('member', { isDefault: true }), role('mod', { powers: '["moderate","manageMembers"]', emoji: '🛡️', color: 'lavender' }), role('dogpark-app', { isBot: true }));
      t.membership.push(
        { id: `${G}#${ME}`, groupDid: G, memberDid: ME, roles: '["member"]', joinedAt: 1, confirmed: true },
        { id: `${G}#${OTHER}`, groupDid: G, memberDid: OTHER, roles: '["member","mod"]', joinedAt: 2, confirmed: true },
        { id: `${G}#did:plc:bot`, groupDid: G, memberDid: 'did:plc:bot', roles: '["dogpark-app"]', joinedAt: 0, confirmed: true },
      );
    });
    const { dp } = backend.person(ME, createChatCrypto());
    await dp.init();
    let state: Loadable<GroupDetail> | null = null;
    const off = dp.groups.group(G).subscribe((s) => (state = s));
    await tick();
    await tick();
    expect(state!.status).toBe('ready');
    expect(state!.data.members.map((m) => [m.person.displayName, m.roles.map((r) => r.roleId)])).toEqual([
      ['Me', ['member']],
      ['Other', ['member', 'mod']],
    ]);
    expect(state!.data.roles.map((r) => r.roleId)).toEqual(['member', 'mod']);
    expect(state!.data.roles[1]).toMatchObject({ color: 'lavender', emoji: '🛡️' });
    expect(state!.data.viewer.can.moderate).toBe(false);
    backend.server.write((t) => (t.membership.find((m) => m.memberDid === ME)!.roles = '["member","mod"]'));
    expect(state!.data.viewer.powers).toEqual(['manageMembers', 'moderate']);
    off();
  });
});

describe('channels', () => {
  const channel = (id: string, groupDid: string, name: string, messageSeq: number): ChannelRow => ({ id, groupDid, name, description: '', readRoles: '[]', messageSeq, lastMessageAt: 0, createdAt: 0 });

  test('unread is the sequence past my read marker, never negative', () => {
    expect(unreadCount(10, 4)).toBe(6);
    expect(unreadCount(3, 5)).toBe(0);
  });

  test('channels are grouped by group with totals; no read marker means all unread', () => {
    const groups = new Map([
      ['did:plc:b', { name: 'Beta' }],
      ['did:plc:a', { name: 'Alpha' }],
    ]) as unknown as Map<string, never>;
    const out = groupChannels(
      [channel('c2', 'did:plc:a', 'zebra', 5), channel('c1', 'did:plc:a', 'general', 10), channel('c3', 'did:plc:b', 'general', 2)],
      [{ id: 'c1#me', memberDid: ME, channelId: 'c1', lastReadSeq: 7 }],
      groups,
    );
    expect(out.map((g) => [g.groupDid, g.unread, g.channels.map((c) => `${c.name}:${c.unread}`)])).toEqual([
      ['did:plc:a', 8, ['general:3', 'zebra:5']],
      ['did:plc:b', 2, ['general:2']],
    ]);
  });

  test('mark read moves the marker and the count drops live', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    backend.server.write((t) => {
      t.group.push({ did: G, handle: 'g.groups.test', name: 'Dogs', description: '', avatarUrl: '', bannerUrl: '', visibility: 'private', joinPolicy: 'open', listed: true, zipMode: 'off', zipList: '[]', memberCount: 1, postSeq: 0, createdAt: 1, updatedAt: 1, area: '' } satisfies GroupRow);
      t.membership.push({ id: `${G}#${ME}`, groupDid: G, memberDid: ME, roles: '["member"]', joinedAt: 1, confirmed: true });
      t.channel.push(channel('ch1', G, 'general', 12));
    });
    const { dp } = backend.person(ME, createChatCrypto());
    await dp.init();
    let groups: ChannelGroup[] = [];
    let total = -1;
    const off = dp.channels.mine.subscribe((s) => (groups = s.data));
    const offTotal = dp.channels.unreadTotal.subscribe((n) => (total = n));
    await tick();
    expect(groups[0]!.channels[0]!.unread).toBe(12);
    expect(groups[0]!.group?.name).toBe('Dogs');
    await dp.channels.markRead('ch1', 10);
    expect(groups[0]!.channels[0]!.unread).toBe(2);
    expect(total).toBe(2);
    off();
    offTotal();
  });
});

describe('notifications', () => {
  test('unread count and mark read', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    backend.addUser(OTHER, 'other.test', 'Other');
    backend.server.write((t) => {
      for (const kind of ['mention', 'comment', 'somethingNew']) {
        t.notification.push({ id: backend.server.notificationId(), recipientDid: ME, kind, actorDid: OTHER, groupDid: G, subjectUri: 'x', preview: kind, createdAt: 1, readAt: 0, postUri: '' });
      }
    });
    const { dp } = backend.person(ME, createChatCrypto());
    await dp.init();
    let unread = -1;
    let kinds: string[] = [];
    const off = dp.notifications.unreadCount.subscribe((n) => (unread = n));
    const offList = dp.notifications.list.subscribe((s) => (kinds = s.data.items.map((i) => `${i.kind}:${i.actor?.displayName}`)));
    await tick();
    await tick();
    expect(unread).toBe(3);
    // Kinds this version does not know are left out of the list.
    expect(kinds).toEqual(['comment:Other', 'mention:Other']);
    await dp.notifications.markRead();
    expect(unread).toBe(0);
    off();
    offList();
  });
});

describe('events', () => {
  test('my RSVPs by event, unknown statuses left out', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    backend.server.write((t) => {
      t.rsvp.push({ id: `e1#${ME}`, eventUri: 'e1', attendeeDid: ME, status: 'going', isGuest: false, updatedAt: 1, checkedInAt: 0, checkedInBy: '' });
      t.rsvp.push({ id: `e2#${ME}`, eventUri: 'e2', attendeeDid: ME, status: 'maybe', isGuest: false, updatedAt: 1, checkedInAt: 0, checkedInBy: '' });
      t.rsvp.push({ id: `e1#${OTHER}`, eventUri: 'e1', attendeeDid: OTHER, status: 'declined', isGuest: false, updatedAt: 1, checkedInAt: 0, checkedInBy: '' });
    });
    const { dp } = backend.person(ME, createChatCrypto());
    await dp.init();
    let mine: [string, string][] = [];
    const off = dp.events.myRsvps.subscribe((s) => (mine = [...s.data]));
    await tick();
    await tick();
    expect(mine).toEqual([['e1', 'going']]);
    off();
  });
});

describe('session', () => {
  test('mobile sign-in exchanges the deep-link code and keeps the token in secure storage', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    let shown = '';
    backend.routes.set('POST /api/auth/exchange', (_did, req) => {
      const { code, verifier } = req.json as { code: string; verifier: string };
      expect(code).toBe('abc');
      shown = verifier;
      return { body: { sessionToken: ME, expiresAt: Date.now() + 1000_000 } };
    });
    const person = backend.person(ME, createChatCrypto());
    person.platform.secureData.clear();
    await person.dp.init();
    expect(person.dp.session.current.status).toBe('signedOut');
    person.platform.authResult = 'dogpark://auth?code=abc';
    await person.dp.session.signIn('me.test');
    const opened = person.platform.openedAuth[0]!;
    expect(opened).toStartWith(`${API_BASE}/auth/login?mode=signin&identifier=me.test&client=mobile&challenge=`);
    // The exchange shows the secret whose hash went out with the sign-in, and then forgets it.
    expect(signInChallenge(shown)).toBe(opened.split('challenge=')[1]!);
    expect(person.platform.secureData.has('dogpark.signin')).toBe(false);
    expect(person.dp.session.current.status).toBe('signedIn');
    expect(JSON.parse(person.platform.secureData.get('dogpark.session')!).token).toBe(ME);
    await tick();
    let connection = '';
    person.dp.connection.subscribe((c) => (connection = c))();
    expect(connection).toBe('connected');
  });

  test('a sign-in link nobody asked for changes nothing', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    await person.dp.init();
    expect(person.dp.session.current.status).toBe('signedIn');
    // Any page or app can open these; with no sign-in under way neither reaches the API or signs out.
    await person.dp.session.handleAuthRedirect('dogpark://auth?error=Signed%20out');
    await person.dp.session.handleAuthRedirect('dogpark://auth?code=someone-elses');
    expect(person.dp.session.current.status).toBe('signedIn');
    expect(person.platform.requests.some((r) => r.path === '/api/auth/exchange')).toBe(false);
  });

  test('closing the sign-in browser forgets the half-made sign-in', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    person.platform.secureData.clear();
    await person.dp.init();
    person.platform.authResult = null;
    await person.dp.session.signIn('me.test');
    expect(person.platform.secureData.has('dogpark.signin')).toBe(false);
    await person.dp.session.handleAuthRedirect('dogpark://auth?code=late');
    expect(person.platform.requests.some((r) => r.path === '/api/auth/exchange')).toBe(false);
    expect(person.dp.session.current.status).toBe('signedOut');
  });

  test('a 401 anywhere signs out locally and closes the realtime connection', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    await person.dp.init();
    await tick();
    const realtime = person.realtime();
    backend.routes.set('GET /api/groups/search', () => ({ status: 401, body: { error: 'AuthRequired', message: 'Session expired.' } }));
    await expect(person.dp.groups.search('dogs')).rejects.toMatchObject({ code: 'AuthRequired' });
    expect(person.dp.session.current.status).toBe('signedOut');
    expect(realtime.closed).toBe(true);
    expect(person.platform.secureData.has('dogpark.session')).toBe(false);
  });

  test('signing out everywhere signs this device out, and says so when the server did not do it', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    await person.dp.init();
    await tick();
    const realtime = person.realtime();

    // Someone doing this for a lost phone must not be told it worked when it did not.
    backend.routes.set('POST /api/auth/logout-all', () => ({ status: 503, body: { error: 'Unavailable', message: 'Dog Park is restarting. Try again in a moment.' } }));
    await expect(person.dp.session.signOutEverywhere()).rejects.toMatchObject({ message: 'Dog Park is restarting. Try again in a moment.' });
    expect(person.dp.session.current.status).toBe('signedIn');
    expect(realtime.closed).toBe(false);

    let asked = 0;
    backend.routes.set('POST /api/auth/logout-all', (did) => {
      if (did === ME) asked += 1;
      return { body: { ok: true } };
    });
    await person.dp.session.signOutEverywhere();
    expect(asked).toBe(1);
    expect(person.dp.session.current.status).toBe('signedOut');
    expect(realtime.closed).toBe(true);
    expect(person.platform.secureData.has('dogpark.session')).toBe(false);
  });

  test('signing out everywhere removes the chat key from this device only once the server has done it', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    await person.dp.init();
    await tick();
    await person.dp.e2ee.setup('correct horse battery staple');
    const keyName = `dogpark.e2ee.${ME}`;
    expect(person.platform.secureData.has(keyName)).toBe(true);

    backend.routes.set('POST /api/auth/logout-all', () => ({ status: 503, body: { error: 'Unavailable', message: 'Dog Park is restarting. Try again in a moment.' } }));
    await expect(person.dp.signOutEverywhere({ forgetChatKey: true })).rejects.toMatchObject({ message: 'Dog Park is restarting. Try again in a moment.' });
    // Still signed in, and still able to read their chats.
    expect(person.dp.session.current.status).toBe('signedIn');
    expect(person.platform.secureData.has(keyName)).toBe(true);

    backend.routes.set('POST /api/auth/logout-all', () => ({ body: { ok: true } }));
    await person.dp.signOutEverywhere({ forgetChatKey: true });
    expect(person.dp.session.current.status).toBe('signedOut');
    expect(person.platform.secureData.has(keyName)).toBe(false);
  });

  test('a device signed out from somewhere else notices at once', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const laptop = backend.person(ME, createChatCrypto());
    await laptop.dp.init();
    await tick();
    const realtime = laptop.realtime();
    expect(laptop.dp.session.current.status).toBe('signedIn');

    // The person signs out everywhere on their phone. The laptop's connection is not closed; it
    // stops being them, and its session is gone. Nothing is tapped on the laptop.
    backend.routes.set('GET /api/me', () => ({ status: 401, body: { error: 'AuthRequired', message: 'Please sign in again.' } }));
    backend.server.cutOff(ME);
    await tick();
    expect(laptop.dp.session.current.status).toBe('signedOut');
    expect(realtime.closed).toBe(true);
    expect(laptop.platform.secureData.has('dogpark.session')).toBe(false);
  });

  test('rows that go missing for another reason do not sign anyone out', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    await person.dp.init();
    await tick();
    // The session is fine, so asking the API changes nothing.
    backend.server.cutOff(ME);
    await tick();
    expect(person.dp.session.current.status).toBe('signedIn');
  });

  test('onboarding validates the name before sending', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    await person.dp.init();
    await expect(person.dp.session.completeOnboarding({ displayName: '   ' })).rejects.toMatchObject({ code: 'InvalidRequest' });
    expect(person.platform.requests.some((r) => r.path === '/api/me/onboarding')).toBe(false);
  });

  test('the location is sent unasked only once allowed, and at most every ten minutes', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    const sent = () => person.platform.requests.filter((r) => r.path === '/api/me/location').length;
    person.platform.position = { latitude: 45.5201, longitude: -122.6802 };
    await person.dp.init();
    await tick();
    // Not allowed yet: opening the app must not ask.
    expect(sent()).toBe(0);
    person.platform.locationPermission = 'granted';
    person.platform.emitAppState('foreground');
    await tick();
    expect(sent()).toBe(1);
    expect(person.dp.session.current.status === 'signedIn' && person.dp.session.current.me.location).toMatchObject({ latitude: 45.52, longitude: -122.68 });
    person.platform.emitAppState('foreground');
    await tick();
    expect(sent()).toBe(1);
    // Opening the app takes a recent fix; tapping "Update" asks for where the device is now.
    expect(person.platform.freshAsks).toEqual([false]);
    expect(await person.dp.session.shareLocation()).toBe('shared');
    expect(person.platform.freshAsks).toEqual([false, true]);
    // Refused in the browser: sharing says so instead of failing silently.
    person.platform.locationPermission = 'denied';
    expect(await person.dp.session.shareLocation()).toBe('denied');
    await person.dp.session.forgetLocation();
    expect(person.dp.session.current.status === 'signedIn' && person.dp.session.current.me.location).toBeNull();
    // Forgotten stays forgotten on this device, even with location still allowed and the app
    // started again...
    person.platform.locationPermission = 'granted';
    const puts = () => person.platform.requests.filter((r) => r.path === '/api/me/location' && r.method === 'PUT').length;
    const before = puts();
    const again = backend.person(ME, createChatCrypto(), 'bearer', person.platform);
    await again.dp.init();
    await tick();
    expect(puts()).toBe(before);
    expect(await person.dp.session.locationRefreshOn()).toBe(false);
    // ...until the person shares it again by hand.
    expect(await person.dp.session.shareLocation()).toBe('shared');
    expect(await person.dp.session.locationRefreshOn()).toBe(true);
  });
});

describe('media', () => {
  test('media URLs get the media token in bearer mode only', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const mobile = backend.person(ME, createChatCrypto(), 'bearer');
    await mobile.dp.init();
    expect(mobile.dp.media.url('abc')).toBe(`${API_BASE}/media/abc?t=media-${encodeURIComponent(ME)}`);
    let src: (u: string) => string = () => '';
    mobile.dp.media.src.subscribe((f) => (src = f))();
    expect(src('https://elsewhere.test/x.png')).toBe('https://elsewhere.test/x.png');
    expect(src('/media/q/thumb')).toBe(`${API_BASE}/media/q/thumb?t=media-${encodeURIComponent(ME)}`);
  });

  test('a file planUpload rejects fails without a request; an oversized image is marked as compressing', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    backend.routes.set('POST /api/media', () => ({ body: { id: 'm1', kind: 'image', mime: 'image/jpeg', size: 1, width: 1, height: 1, durationMs: 0, name: 'a', status: 'ready', error: '', url: '', thumbUrl: '', compressed: true } }));
    const person = backend.person(ME, createChatCrypto());
    await person.dp.init();
    const before = person.platform.requests.length;
    const bad = person.dp.media.upload(fakeFile('a.exe', 'application/x-msdownload', new Uint8Array(3)), { kind: 'group', id: G });
    await expect(bad.done).rejects.toMatchObject({ code: 'UnsupportedMedia' });
    expect(person.platform.requests.length).toBe(before);

    const big = { ...fakeFile('big.png', 'image/png', new Uint8Array(4)), size: 30 * 1024 * 1024 };
    const upload = person.dp.media.upload(big, { kind: 'group', id: G });
    const phases: string[] = [];
    const off = upload.state.subscribe((s) => phases.push(s.phase === 'processing' ? `processing:${s.compressing}` : s.phase));
    await upload.done;
    off();
    expect(upload.plan.action).toBe('compress');
    // The fake reports progress synchronously, so the store is already past `uploading` when watched.
    expect(phases).toEqual(['processing:true', 'ready']);
  });

  test('uploads go three at a time, and one cancelled while it waits is never sent', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    let inFlight = 0;
    let most = 0;
    let received = 0;
    backend.routes.set('POST /api/media', async () => {
      received++;
      most = Math.max(most, ++inFlight);
      await tick();
      inFlight--;
      return { body: { id: `m${received}`, kind: 'image', mime: 'image/png', size: 1, width: 1, height: 1, durationMs: 0, name: 'a', status: 'ready', error: '', url: '', thumbUrl: '', compressed: false } };
    });
    const person = backend.person(ME, createChatCrypto());
    await person.dp.init();
    // A post with every attachment it may have, picked in one go.
    const uploads = Array.from({ length: 10 }, (_, i) => person.dp.media.upload(fakeFile(`${i}.png`, 'image/png', new Uint8Array(4)), { kind: 'group', id: G }));
    uploads[9]!.cancel();
    const results = await Promise.allSettled(uploads.map((upload) => upload.done));
    expect(results.filter((result) => result.status === 'fulfilled').length).toBe(9);
    expect(results[9]).toMatchObject({ status: 'rejected', reason: { code: 'Cancelled' } });
    expect({ most, received }).toEqual({ most: 3, received: 9 });
  });
});
