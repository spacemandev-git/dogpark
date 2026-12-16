/** The viewer's powers, channel unread counts, notifications, session behaviour and media helpers. */

import { describe, expect, test } from 'bun:test';
import { POWER_PERMISSIONS } from '@dogpark/shared';
import type { ChannelRow, GroupRow, RoleRow } from '@dogpark/index';
import { createChatCrypto } from './chat/crypto-adapter.ts';
import { computeViewer, groupView, roleView, type GroupDetail } from './groups.ts';
import { groupChannels, unreadCount, type ChannelGroup } from './channels.ts';
import type { Loadable } from './live.ts';
import type { MemberListState } from './member-list.ts';
import { FakeBackend, API_BASE } from './testing/fake-backend.ts';
import { fakeFile } from './testing/fake-platform.ts';

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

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
    const group = { ...groupView({ did: 'did:plc:g', handle: 'g', name: 'G', description: '', avatarUrl: '', bannerUrl: '', visibility: 'private', joinPolicy: 'open', listed: true, memberCount: 1, postSeq: 0, createdAt: 1, updatedAt: 1, area: '', createGroups: '' }), area };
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

  test('the group store joins roles, members (bot hidden, holders of powers first) and my powers live', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    backend.addUser(OTHER, 'other.test', 'Other');
    backend.addUser('did:plc:bot', 'bot.test', 'Dog Park');
    backend.server.write((t) => {
      t.group.push({ did: G, handle: 'g.groups.test', name: 'Dogs', description: '', avatarUrl: '', bannerUrl: '', visibility: 'private', joinPolicy: 'approval', listed: true, memberCount: 3, postSeq: 0, createdAt: 1, updatedAt: 1, area: '', createGroups: '' });
      t.role.push(role('member', { isDefault: true }), role('mod', { powers: '["moderate","manageMembers"]', emoji: '🛡️', color: 'lavender' }), role('dogpark-app', { isBot: true }));
      t.membership.push(
        { id: `${G}#${ME}`, groupDid: G, memberDid: ME, roles: '["member"]', joinedAt: 1, confirmed: true },
        { id: `${G}#${OTHER}`, groupDid: G, memberDid: OTHER, roles: '["member","mod"]', joinedAt: 2, confirmed: true },
        { id: `${G}#did:plc:bot`, groupDid: G, memberDid: 'did:plc:bot', roles: '["dogpark-app"]', joinedAt: 0, confirmed: true },
      );
    });
    const { social } = backend.person(ME, createChatCrypto());
    await social.init();
    let state: Loadable<GroupDetail> | null = null;
    const off = social.groups.group(G).subscribe((s) => (state = s));
    await tick();
    await tick();
    expect(state!.status).toBe('ready');
    expect(state!.data.members.map((m) => [m.person.displayName, m.roles.map((r) => r.roleId)])).toEqual([
      ['Other', ['member', 'mod']],
      ['Me', ['member']],
    ]);
    expect(state!.data.moreMembersAfter).toBeNull();
    expect(state!.data.roles.map((r) => r.roleId)).toEqual(['member', 'mod']);
    expect(state!.data.roles[1]).toMatchObject({ color: 'lavender', emoji: '🛡️' });
    expect(state!.data.viewer.can.moderate).toBe(false);
    backend.server.write((t) => (t.membership.find((m) => m.memberDid === ME)!.roles = '["member","mod"]'));
    expect(state!.data.viewer.powers).toEqual(['manageMembers', 'moderate']);
    off();
  });
});

describe('member list', () => {
  test('pages follow the live head, and a member who left steps the next page back, skipping and repeating no one', async () => {
    const backend = new FakeBackend();
    const did = (n: number) => `did:plc:p${String(n).padStart(2, '0')}`;
    backend.addUser(ME, 'me.test', 'Zed');
    for (let n = 0; n < 59; n++) backend.addUser(did(n), `p${n}.test`, `P${String(n).padStart(2, '0')}`);
    backend.server.write((t) => {
      t.group.push({ did: G, handle: 'g.groups.test', name: 'Dogs', description: '', avatarUrl: '', bannerUrl: '', visibility: 'private', joinPolicy: 'approval', listed: true, memberCount: 60, postSeq: 0, createdAt: 1, updatedAt: 1, area: '', createGroups: '' });
      t.role.push(role('member', { isDefault: true }));
      for (const m of [ME, ...Array.from({ length: 59 }, (_, n) => did(n))]) t.membership.push({ id: `${G}#${m}`, groupDid: G, memberDid: m, roles: '["member"]', joinedAt: 1, confirmed: true });
    });
    // The server's pages, five at a time, in name order; an anchor no longer a member is a 409.
    const route = (_me: string | null, request: { query: Map<string, string> }) => {
      const order = backend.server.tables.membership
        .filter((m) => m.groupDid === G)
        .map((m) => ({ m, u: backend.server.tables.user.find((u) => u.did === m.memberDid)! }))
        .sort((a, b) => (a.u.displayName.toLowerCase() < b.u.displayName.toLowerCase() ? -1 : 1));
      const after = request.query.get('after');
      const at = after ? order.findIndex((x) => x.m.memberDid === after) : -1;
      if (after && at < 0) return { status: 409, body: { error: 'Conflict', message: 'left' } };
      const page = order.slice(at + 1, at + 6);
      const members = page.map(({ m, u }) => ({ user: { did: u.did, handle: u.handle, displayName: u.displayName, avatarUrl: '' }, roles: ['member'], joinedAt: 1, confirmed: true }));
      return { body: { members, next: at + 6 < order.length ? page.at(-1)!.m.memberDid : null } };
    };
    backend.routes.set(`GET /api/groups/${G}/members`, route);
    backend.routes.set(`GET /api/groups/${encodeURIComponent(G)}/members`, route);
    const { social } = backend.person(ME, createChatCrypto());
    await social.init();
    const list = social.groups.memberList(G);
    let state: MemberListState | null = null;
    const off = list.state.subscribe((s) => (state = s));
    await tick();
    await tick();
    // The head is the first 50 by name; my own row sorts last and waits in `me`.
    expect(state!.members.map((m) => m.did)).toEqual(Array.from({ length: 50 }, (_, n) => did(n)));
    expect(state!.me?.did).toBe(ME);
    expect(state!.more).toBe(true);
    await list.more();
    expect(state!.members.slice(50).map((m) => m.did)).toEqual([did(50), did(51), did(52), did(53), did(54)]);
    backend.server.write((t) => (t.membership = t.membership.filter((m) => m.memberDid !== did(54))));
    await list.more();
    const dids = state!.members.map((m) => m.did);
    expect(dids.slice(55)).toEqual([did(55), did(56), did(57), did(58), ME]);
    expect(new Set(dids).size).toBe(dids.length);
    expect(state!.more).toBe(false);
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
      t.group.push({ did: G, handle: 'g.groups.test', name: 'Dogs', description: '', avatarUrl: '', bannerUrl: '', visibility: 'private', joinPolicy: 'open', listed: true, memberCount: 1, postSeq: 0, createdAt: 1, updatedAt: 1, area: '', createGroups: '' } satisfies GroupRow);
      t.membership.push({ id: `${G}#${ME}`, groupDid: G, memberDid: ME, roles: '["member"]', joinedAt: 1, confirmed: true });
      t.channel.push(channel('ch1', G, 'general', 12));
    });
    const { social } = backend.person(ME, createChatCrypto());
    await social.init();
    let groups: ChannelGroup[] = [];
    let total = -1;
    const off = social.channels.mine.subscribe((s) => (groups = s.data));
    const offTotal = social.channels.unreadTotal.subscribe((n) => (total = n));
    await tick();
    expect(groups[0]!.channels[0]!.unread).toBe(12);
    expect(groups[0]!.group?.name).toBe('Dogs');
    await social.channels.markRead('ch1', 10);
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
      // A member: notifications show only to someone who may still read their group.
      t.membership.push({ id: `${G}#${ME}`, groupDid: G, memberDid: ME, roles: '["member"]', joinedAt: 1, confirmed: true });
      for (const kind of ['mention', 'comment', 'somethingNew']) {
        t.notification.push({ id: backend.server.notificationId(), recipientDid: ME, kind, actorDid: OTHER, groupDid: G, subjectUri: 'x', preview: kind, createdAt: 1, readAt: 0, postUri: '' });
      }
    });
    const { social } = backend.person(ME, createChatCrypto());
    await social.init();
    let unread = -1;
    let kinds: string[] = [];
    const off = social.notifications.unreadCount.subscribe((n) => (unread = n));
    const offList = social.notifications.list.subscribe((s) => (kinds = s.data.items.map((i) => `${i.kind}:${i.actor?.displayName}`)));
    await tick();
    await tick();
    expect(unread).toBe(3);
    // Kinds this version does not know are left out of the list.
    expect(kinds).toEqual(['comment:Other', 'mention:Other']);
    await social.notifications.markRead();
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
    const { social } = backend.person(ME, createChatCrypto());
    await social.init();
    let mine: [string, string][] = [];
    const off = social.events.myRsvps.subscribe((s) => (mine = [...s.data]));
    await tick();
    await tick();
    expect(mine).toEqual([['e1', 'going']]);
    off();
  });
});

describe('session', () => {
  test('the session is the site\'s cookie: with one, me loads and realtime connects; without, signed out', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    await person.social.init();
    expect(person.social.session.current.status).toBe('signedIn');
    await tick();
    let connection = '';
    person.social.connection.subscribe((c) => (connection = c))();
    expect(connection).toBe('connected');
    // Nothing about the session is kept by the client itself.
    expect(person.platform.secureData.size).toBe(0);
    expect(person.platform.requests.every((r) => r.headers.authorization === undefined)).toBe(true);

    const visitor = backend.person(OTHER, createChatCrypto());
    visitor.platform.cookie = null;
    await visitor.social.init();
    expect(visitor.social.session.current).toEqual({ status: 'signedOut' });
  });

  test('no answer from the API at startup is unavailable, not signed out, and init tries again', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    let signOuts = 0;
    person.social.session.onSignOut(() => signOuts++);

    // The site answers the social API's paths in plain text while its runtime is down. (With a 503;
    // a 500 here, because that is not retried and the retries of a 503 are `api.test.ts`'s.)
    const down = new TextEncoder().encode('The social space is not available right now. Try again in a minute.');
    backend.routes.set('GET /api/me', () => ({ status: 500, bytes: down }));
    await person.social.init();
    expect(person.social.session.current).toMatchObject({ status: 'unavailable' });
    expect(() => person.realtime()).toThrow();

    backend.routes.delete('GET /api/me');
    await person.social.init();
    expect(person.social.session.current.status).toBe('signedIn');
    expect(signOuts).toBe(0);

    // Unavailable never hides a sign-out: a 401 on the next try is signed out as usual.
    const visitor = backend.person(OTHER, createChatCrypto());
    backend.routes.set('GET /api/me', () => ({ status: 500, body: { error: 'Internal', message: 'Something went wrong.' } }));
    await visitor.social.init();
    backend.routes.delete('GET /api/me');
    expect(visitor.social.session.current.status).toBe('unavailable');
    visitor.platform.cookie = null;
    await visitor.social.init();
    expect(visitor.social.session.current).toEqual({ status: 'signedOut' });
  });

  test('signing in is the site\'s sign-in page, coming back to where the person was', () => {
    const backend = new FakeBackend();
    const person = backend.person(ME, createChatCrypto());
    expect(person.social.session.signInUrl('/g/dogs?tab=events')).toBe(`${API_BASE}/login?returnTo=${encodeURIComponent('/g/dogs?tab=events')}`);
    expect(person.social.session.signInUrl()).toBe(`${API_BASE}/login?returnTo=%2F`);
  });

  test('a member whose sign-in has not granted the group permissions is blocked for consent, and signing in again unblocks', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    backend.refused.set(ME, 'consent');
    const person = backend.person(ME, createChatCrypto());
    await person.social.init();
    expect(person.social.session.current).toMatchObject({ status: 'blocked', reason: 'consent' });
    await tick();
    expect(() => person.realtime()).toThrow();
    // They went through /login again and granted them; the next load finds them signed in.
    backend.refused.delete(ME);
    await person.social.session.refreshMe();
    expect(person.social.session.current.status).toBe('signedIn');
  });

  test('a member whose server refused the permissions is blocked as unsupported; one blocked later loses realtime', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    let signOuts = 0;
    person.social.session.onSignOut(() => signOuts++);
    await person.social.init();
    await tick();
    const realtime = person.realtime();
    backend.refused.set(ME, 'unsupported');
    await expect(person.social.groups.search('dogs')).rejects.toMatchObject({ code: 'SocialUnsupported' });
    expect(person.social.session.current).toMatchObject({ status: 'blocked', reason: 'unsupported' });
    expect(realtime.closed).toBe(true);
    // What the device held of their groups and chats goes, as on a sign-out.
    expect(signOuts).toBe(1);
  });

  test('a 401 anywhere signs out locally and closes the realtime connection', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    await person.social.init();
    await tick();
    const realtime = person.realtime();
    backend.routes.set('GET /api/groups/search', () => ({ status: 401, body: { error: 'AuthRequired', message: 'Session expired.' } }));
    await expect(person.social.groups.search('dogs')).rejects.toMatchObject({ code: 'AuthRequired' });
    expect(person.social.session.current.status).toBe('signedOut');
    expect(realtime.closed).toBe(true);
  });

  test('signing out posts the site\'s /logout and drops the cookie, even when that fails', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    await person.social.init();
    await tick();
    const realtime = person.realtime();
    await person.social.signOut();
    expect(person.platform.requests.some((r) => r.method === 'POST' && r.path === '/logout')).toBe(true);
    expect(person.platform.cookie).toBeNull();
    expect(person.social.session.current.status).toBe('signedOut');
    expect(realtime.closed).toBe(true);

    const other = backend.person(ME, createChatCrypto());
    await other.social.init();
    backend.routes.set('POST /logout', () => ({ status: 503, body: { error: 'Unavailable', message: 'Restarting.' } }));
    await other.social.signOut();
    expect(other.social.session.current.status).toBe('signedOut');
  });

  test('signing out everywhere signs this device out, and says so when the server did not do it', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    await person.social.init();
    await tick();
    const realtime = person.realtime();

    // Someone doing this for a lost phone must not be told it worked when it did not.
    backend.routes.set('POST /logout/everywhere', () => ({ status: 503, body: { error: 'Unavailable', message: 'Dog Park is restarting. Try again in a moment.' } }));
    await expect(person.social.session.signOutEverywhere()).rejects.toMatchObject({ message: 'Dog Park is restarting. Try again in a moment.' });
    expect(person.social.session.current.status).toBe('signedIn');
    expect(realtime.closed).toBe(false);

    backend.routes.delete('POST /logout/everywhere');
    const phone = backend.person(ME, createChatCrypto());
    await person.social.session.signOutEverywhere();
    expect(person.platform.requests.some((r) => r.method === 'POST' && r.path === '/logout/everywhere')).toBe(true);
    expect(person.social.session.current.status).toBe('signedOut');
    expect(realtime.closed).toBe(true);
    // Every other device's cookie has stopped working too.
    await phone.social.init();
    expect(phone.social.session.current.status).toBe('signedOut');
  });

  test('signing out everywhere removes the chat key from this device only once the server has done it', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    await person.social.init();
    await tick();
    await person.social.e2ee.setup('correct horse battery staple');
    const keyName = `dogpark.e2ee.${ME}`;
    expect(person.platform.secureData.has(keyName)).toBe(true);

    backend.routes.set('POST /logout/everywhere', () => ({ status: 503, body: { error: 'Unavailable', message: 'Dog Park is restarting. Try again in a moment.' } }));
    await expect(person.social.signOutEverywhere({ forgetChatKey: true })).rejects.toMatchObject({ message: 'Dog Park is restarting. Try again in a moment.' });
    // Still signed in, and still able to read their chats.
    expect(person.social.session.current.status).toBe('signedIn');
    expect(person.platform.secureData.has(keyName)).toBe(true);

    backend.routes.delete('POST /logout/everywhere');
    await person.social.signOutEverywhere({ forgetChatKey: true });
    expect(person.social.session.current.status).toBe('signedOut');
    expect(person.platform.secureData.has(keyName)).toBe(false);
  });

  test('a device signed out from somewhere else notices at once', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const laptop = backend.person(ME, createChatCrypto());
    await laptop.social.init();
    await tick();
    const realtime = laptop.realtime();
    expect(laptop.social.session.current.status).toBe('signedIn');

    // The person signs out everywhere on their phone. The laptop's connection is not closed; it
    // stops being them, and its session is gone. Nothing is tapped on the laptop.
    backend.routes.set('GET /api/me', () => ({ status: 401, body: { error: 'AuthRequired', message: 'Please sign in again.' } }));
    backend.server.cutOff(ME);
    await tick();
    expect(laptop.social.session.current.status).toBe('signedOut');
    expect(realtime.closed).toBe(true);
  });

  test('rows that go missing for another reason do not sign anyone out', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    await person.social.init();
    await tick();
    // The session is fine, so asking the API changes nothing.
    backend.server.cutOff(ME);
    await tick();
    expect(person.social.session.current.status).toBe('signedIn');
  });

  test('onboarding sends only the location: the name is the Dog Park profile', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    backend.routes.set('POST /api/me/onboarding', (did) => ({ body: backend.me(did!) }));
    const person = backend.person(ME, createChatCrypto());
    await person.social.init();
    await expect(person.social.session.completeOnboarding({ location: { latitude: 999, longitude: 0 } })).rejects.toMatchObject({ code: 'InvalidRequest' });
    expect(person.platform.requests.some((r) => r.path === '/api/me/onboarding')).toBe(false);
    await person.social.session.completeOnboarding();
    await person.social.session.completeOnboarding({ location: { latitude: 45.52, longitude: -122.68 } });
    const sent = person.platform.requests.filter((r) => r.path === '/api/me/onboarding').map((r) => JSON.parse(r.body as string) as unknown);
    expect(sent).toEqual([{}, { location: { latitude: 45.52, longitude: -122.68 } }]);
  });

  test('the location is sent unasked only once allowed, and at most every ten minutes', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    const sent = () => person.platform.requests.filter((r) => r.path === '/api/me/location').length;
    person.platform.position = { latitude: 45.5201, longitude: -122.6802 };
    await person.social.init();
    await tick();
    // Not allowed yet: opening the app must not ask.
    expect(sent()).toBe(0);
    person.platform.locationPermission = 'granted';
    person.platform.emitAppState('foreground');
    await tick();
    expect(sent()).toBe(1);
    expect(person.social.session.current.status === 'signedIn' && person.social.session.current.me.location).toMatchObject({ latitude: 45.52, longitude: -122.68 });
    person.platform.emitAppState('foreground');
    await tick();
    expect(sent()).toBe(1);
    // Opening the app takes a recent fix; tapping "Update" asks for where the device is now.
    expect(person.platform.freshAsks).toEqual([false]);
    expect(await person.social.session.shareLocation()).toBe('shared');
    expect(person.platform.freshAsks).toEqual([false, true]);
    // Refused in the browser: sharing says so instead of failing silently.
    person.platform.locationPermission = 'denied';
    expect(await person.social.session.shareLocation()).toBe('denied');
    await person.social.session.forgetLocation();
    expect(person.social.session.current.status === 'signedIn' && person.social.session.current.me.location).toBeNull();
    // Forgotten stays forgotten on this device, even with location still allowed and the app
    // started again...
    person.platform.locationPermission = 'granted';
    const puts = () => person.platform.requests.filter((r) => r.path === '/api/me/location' && r.method === 'PUT').length;
    const before = puts();
    const again = backend.person(ME, createChatCrypto(), person.platform);
    await again.social.init();
    await tick();
    expect(puts()).toBe(before);
    expect(await person.social.session.locationRefreshOn()).toBe(false);
    // ...until the person shares it again by hand.
    expect(await person.social.session.shareLocation()).toBe('shared');
    expect(await person.social.session.locationRefreshOn()).toBe(true);
  });
});

describe('media', () => {
  test('media URLs are absolute on the API and carry no token: the cookie authorises them', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    const person = backend.person(ME, createChatCrypto());
    await person.social.init();
    expect(person.social.media.url('abc')).toBe(`${API_BASE}/media/abc`);
    let src: (u: string) => string = () => '';
    person.social.media.src.subscribe((f) => (src = f))();
    expect(src('https://elsewhere.test/x.png')).toBe('https://elsewhere.test/x.png');
    expect(src('/media/q/thumb')).toBe(`${API_BASE}/media/q/thumb`);
  });

  test('a file planUpload rejects fails without a request; an oversized image is marked as compressing', async () => {
    const backend = new FakeBackend();
    backend.addUser(ME, 'me.test', 'Me');
    backend.routes.set('POST /api/media', () => ({ body: { id: 'm1', kind: 'image', mime: 'image/jpeg', size: 1, width: 1, height: 1, durationMs: 0, name: 'a', status: 'ready', error: '', url: '', thumbUrl: '', compressed: true } }));
    const person = backend.person(ME, createChatCrypto());
    await person.social.init();
    const before = person.platform.requests.length;
    const bad = person.social.media.upload(fakeFile('a.exe', 'application/x-msdownload', new Uint8Array(3)), { kind: 'group', id: G });
    await expect(bad.done).rejects.toMatchObject({ code: 'UnsupportedMedia' });
    expect(person.platform.requests.length).toBe(before);

    const big = { ...fakeFile('big.png', 'image/png', new Uint8Array(4)), size: 30 * 1024 * 1024 };
    const upload = person.social.media.upload(big, { kind: 'group', id: G });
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
    await person.social.init();
    // A post with every attachment it may have, picked in one go.
    const uploads = Array.from({ length: 10 }, (_, i) => person.social.media.upload(fakeFile(`${i}.png`, 'image/png', new Uint8Array(4)), { kind: 'group', id: G }));
    uploads[9]!.cancel();
    const results = await Promise.allSettled(uploads.map((upload) => upload.done));
    expect(results.filter((result) => result.status === 'fulfilled').length).toBe(9);
    expect(results[9]).toMatchObject({ status: 'rejected', reason: { code: 'Cancelled' } });
    expect({ most, received }).toEqual({ most: 3, received: 9 });
  });
});
