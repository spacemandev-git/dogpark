/** Tests for events, share links, guest RSVPs, approval, capacity, tickets and check-in. */

import { describe, expect, test } from 'bun:test';
import { createHarness, TEST_ORIGIN, type Harness, type TestUser } from '../testing/harness.ts';

const EVENT = {
  name: 'Saturday pack walk',
  description: 'Meet at the top of the hill',
  startsAt: '2026-06-06T17:00:00.000Z',
  endsAt: '2026-06-06T19:00:00.000Z',
  timezone: 'America/Los_Angeles',
  location: { name: 'Bernal Hill', address: 'Bernal Heights Blvd' },
  showAttendees: true,
  shareable: true,
};

async function setup(eventOverrides: Record<string, unknown> = {}) {
  const h = await createHarness();
  const host = await h.user('host');
  const member = await h.user('member');
  const guest = await h.user('guest');
  const groupDid = await h.group(host, { visibility: 'private', joinPolicy: 'approval', listed: false });
  const invite = async (u: TestUser) => h.join(u, groupDid, host);
  await invite(member);
  const created = await h.request('POST', '/api/events', { token: host.token, body: { groupDid, ...EVENT, ...eventOverrides } });
  expect(created.status).toBe(200);
  return { h, host, member, guest, groupDid, uri: created.body.uri as string, invite };
}

const rsvp = (h: Harness, u: TestUser, body: Record<string, unknown>) => h.request('POST', '/api/events/rsvp', { token: u.token, body });

describe('creating events', () => {
  test('needs manageEvents, validates times, and tells members', async () => {
    const { h, member, groupDid, uri, host } = await setup();
    expect((await h.request('POST', '/api/events', { token: member.token, body: { groupDid, ...EVENT } })).status).toBe(403);
    expect((await h.request('POST', '/api/events', { token: host.token, body: { groupDid, ...EVENT, endsAt: '2026-06-06T16:00:00.000Z' } })).status).toBe(400);
    expect((await h.request('POST', '/api/events', { token: host.token, body: { groupDid, ...EVENT, timezone: 'Mars/Olympus' } })).status).toBe(400);
    expect((await h.request('POST', '/api/events', { token: host.token, body: { groupDid, ...EVENT, startsAt: 'next tuesday' } })).status).toBe(400);
    expect(h.index.getEvent(uri)).toMatchObject({ name: EVENT.name, startsAt: Date.parse(EVENT.startsAt), shareable: true, cancelled: false });
    expect(h.index.notifications.filter((n) => n.kind === 'eventCreated').map((n) => n.recipientDid)).toEqual([member.did]);
    const edit = await h.request('PATCH', '/api/events', { token: host.token, body: { uri, name: 'Sunday pack walk', capacity: 10 } });
    expect(edit.status).toBe(200);
    expect(h.index.getEvent(uri)).toMatchObject({ name: 'Sunday pack walk', capacity: 10, description: EVENT.description });
    expect((await h.request('PATCH', '/api/events', { token: member.token, body: { uri, name: 'Mine' } })).status).toBe(403);
  });

  test('share links go to members of shareable events only', async () => {
    const { h, member, guest, uri, host, groupDid } = await setup();
    const link = await h.request('GET', '/api/events/share-link', { token: member.token, query: { uri } });
    expect(link.body.url).toBe(`${TEST_ORIGIN}/e/${h.index.getEvent(uri)!.shareToken}`);
    expect((await h.request('GET', '/api/events/share-link', { token: guest.token, query: { uri } })).status).toBe(403);
    const closed = (await h.request('POST', '/api/events', { token: host.token, body: { groupDid, ...EVENT, shareable: false } })).body.uri;
    expect((await h.request('GET', '/api/events/share-link', { token: member.token, query: { uri: closed } })).status).toBe(404);
  });
});

describe('RSVPs and tickets', () => {
  test('going issues a ticket; changing your mind takes it away', async () => {
    const { h, member, uri } = await setup();
    const going = await rsvp(h, member, { eventUri: uri, status: 'going' });
    expect(going.body.status).toBe('going');
    expect(going.body.ticketCode).toBeString();
    expect(h.index.getTicket(uri, member.did)?.code).toBe(going.body.ticketCode);
    expect(h.index.getEvent(uri)!.goingCount).toBe(1);
    const again = await rsvp(h, member, { eventUri: uri, status: 'going' });
    expect(again.body.ticketCode).toBe(going.body.ticketCode);
    const interested = await rsvp(h, member, { eventUri: uri, status: 'interested' });
    expect(interested.body).toEqual({ status: 'interested', ticketCode: null });
    expect(h.index.getTicket(uri, member.did)).toBeUndefined();
    expect(h.index.getEvent(uri)!.goingCount).toBe(0);
  });

  test('guests reach an event only through its share token', async () => {
    const { h, guest, uri } = await setup();
    expect((await rsvp(h, guest, { eventUri: uri, status: 'going' })).status).toBe(404);
    const token = h.index.getEvent(uri)!.shareToken;
    expect((await rsvp(h, guest, { shareToken: 'wrong-token', status: 'going' })).status).toBe(404);
    const preview = await h.request('GET', `/api/events/shared/${token}`, { token: guest.token });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ event: { uri, groupName: 'Bernal Dog Owners', goingCount: 0 }, viewer: { isGroupMember: false, rsvp: null } });
    const going = await rsvp(h, guest, { shareToken: token, status: 'going' });
    expect(going.body.status).toBe('going');
    expect(h.index.getRsvp(uri, guest.did)?.isGuest).toBe(true);
    // Having RSVP'd through the link, the guest may change their answer by URI.
    expect((await rsvp(h, guest, { eventUri: uri, status: 'interested' })).body.status).toBe('interested');
    expect((await h.request('GET', `/api/events/shared/${token}`, { token: guest.token })).body.viewer.rsvp).toBe('interested');
  });

  test('the link shows the event to someone who is not signed in, and nothing more', async () => {
    const { h, uri } = await setup();
    const token = h.index.getEvent(uri)!.shareToken;
    const visitor = await h.request('GET', `/api/events/shared/${token}`);
    expect(visitor.status).toBe(200);
    expect(visitor.body).toMatchObject({ event: { uri, name: EVENT.name, groupName: 'Bernal Dog Owners' }, viewer: null });
    expect(JSON.stringify(visitor.body)).not.toContain('hosts');
    // A session that has ended is a visitor too, not an error.
    expect((await h.request('GET', `/api/events/shared/${token}`, { token: 'no-such-session' })).body.viewer).toBeNull();
    expect((await h.request('GET', '/api/events/shared/wrong-token')).status).toBe(404);
    // Answering still needs an account.
    expect((await h.request('POST', '/api/events/rsvp', { body: { shareToken: token, status: 'going' } })).status).toBe(401);
  });

  test('a link stops working when the event stops being shareable', async () => {
    const { h, guest, host, uri } = await setup();
    const token = h.index.getEvent(uri)!.shareToken;
    await h.request('PATCH', '/api/events', { token: host.token, body: { uri, shareable: false } });
    expect((await h.request('GET', `/api/events/shared/${token}`, { token: guest.token })).status).toBe(404);
    expect((await rsvp(h, guest, { shareToken: token, status: 'going' })).status).toBe(404);
  });

  test('approval-required events hold a going until a host decides', async () => {
    const { h, host, member, guest, uri } = await setup({ requiresApproval: true });
    const asked = await rsvp(h, member, { eventUri: uri, status: 'going' });
    expect(asked.body).toEqual({ status: 'requested', ticketCode: null });
    expect((await h.request('POST', '/api/events/rsvp/decide', { token: guest.token, body: { eventUri: uri, attendeeDid: member.did, accept: true } })).status).toBe(403);
    const accepted = await h.request('POST', '/api/events/rsvp/decide', { token: host.token, body: { eventUri: uri, attendeeDid: member.did, accept: true } });
    expect(accepted.status).toBe(200);
    expect(h.index.getRsvp(uri, member.did)?.status).toBe('going');
    expect(h.index.getTicket(uri, member.did)).toBeDefined();
    expect(h.index.notifications.some((n) => n.kind === 'eventRsvpDecision' && n.recipientDid === member.did)).toBe(true);
    // Deciding again finds nothing waiting.
    expect((await h.request('POST', '/api/events/rsvp/decide', { token: host.token, body: { eventUri: uri, attendeeDid: member.did, accept: true } })).status).toBe(404);
    // Hosts skip their own approval.
    expect((await rsvp(h, host, { eventUri: uri, status: 'going' })).body.status).toBe('going');
  });

  test('capacity is enforced on going and on acceptance', async () => {
    const { h, host, member, guest, uri, invite } = await setup({ capacity: 1 });
    expect((await rsvp(h, member, { eventUri: uri, status: 'going' })).body.status).toBe('going');
    await invite(guest);
    const full = await rsvp(h, guest, { eventUri: uri, status: 'going' });
    expect(full.status).toBe(409);
    expect(full.body.message).toBe('This event is full.');
    expect((await rsvp(h, guest, { eventUri: uri, status: 'interested' })).status).toBe(200);
    await h.request('PATCH', '/api/events', { token: host.token, body: { uri, requiresApproval: true, capacity: 2 } });
    expect((await rsvp(h, guest, { eventUri: uri, status: 'going' })).body.status).toBe('requested');
    await h.request('PATCH', '/api/events', { token: host.token, body: { uri, capacity: 1 } });
    const accept = await h.request('POST', '/api/events/rsvp/decide', { token: host.token, body: { eventUri: uri, attendeeDid: guest.did, accept: true } });
    expect(accept.status).toBe(409);
  });

  test('a cancelled event takes no RSVPs and keeps its attendees', async () => {
    const { h, host, member, uri } = await setup();
    await rsvp(h, member, { eventUri: uri, status: 'going' });
    expect((await h.request('DELETE', '/api/events', { token: member.token, query: { uri } })).status).toBe(403);
    expect((await h.request('DELETE', '/api/events', { token: host.token, query: { uri } })).status).toBe(200);
    expect(h.index.getEvent(uri)?.cancelled).toBe(true);
    expect(h.index.getRsvp(uri, member.did)?.status).toBe('going');
    expect((await rsvp(h, member, { eventUri: uri, status: 'declined' })).status).toBe(409);
  });
});

describe('check-in', () => {
  test('hosts check in valid tickets once, and see an earlier check-in on reuse', async () => {
    const { h, host, member, uri } = await setup();
    const code = (await rsvp(h, member, { eventUri: uri, status: 'going' })).body.ticketCode as string;
    expect((await h.request('POST', '/api/events/checkin', { token: member.token, body: { code } })).status).toBe(403);
    const first = await h.request('POST', '/api/events/checkin', { token: host.token, body: { code } });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ eventUri: uri, alreadyCheckedInAt: null, checkedInAt: h.clock.now, attendee: { did: member.did } });
    const at = h.clock.now;
    h.clock.now += 60_000;
    const second = await h.request('POST', '/api/events/checkin', { token: host.token, body: { code } });
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ alreadyCheckedInAt: at, checkedInAt: at });
    expect(h.index.getRsvp(uri, member.did)).toMatchObject({ checkedInAt: at, checkedInBy: host.did });
    expect((await h.request('POST', '/api/events/checkin/undo', { token: member.token, body: { eventUri: uri, attendeeDid: member.did } })).status).toBe(403);
    expect((await h.request('POST', '/api/events/checkin/undo', { token: host.token, body: { eventUri: uri, attendeeDid: member.did } })).status).toBe(200);
    expect(h.index.getRsvp(uri, member.did)?.checkedInAt).toBe(0);
  });

  test('forged codes and codes from a withdrawn RSVP are refused', async () => {
    const { h, host, member, uri } = await setup();
    const code = (await rsvp(h, member, { eventUri: uri, status: 'going' })).body.ticketCode as string;
    const [payload, signature] = code.split('.');
    const forgedPayload = Buffer.from(JSON.stringify({ e: uri, a: host.did, exp: h.clock.now + 1e9 })).toString('base64url');
    const forged = await h.request('POST', '/api/events/checkin', { token: host.token, body: { code: `${forgedPayload}.${signature}` } });
    expect(forged.status).toBe(403);
    expect(forged.body.error).toBe('Forbidden');
    const otherPurpose = h.deps.secrets.issueToken('media', { e: uri, a: member.did }, 1e9);
    expect((await h.request('POST', '/api/events/checkin', { token: host.token, body: { code: otherPurpose } })).status).toBe(403);
    expect(payload).toBeString();
    await rsvp(h, member, { eventUri: uri, status: 'declined' });
    const stale = await h.request('POST', '/api/events/checkin', { token: host.token, body: { code } });
    expect(stale.status).toBe(409);
  });

  test('a ticket is checked in only at the event the scanner has open', async () => {
    const { h, host, member, groupDid, uri } = await setup();
    const other = (await h.request('POST', '/api/events', { token: host.token, body: { groupDid, ...EVENT, name: 'Sunday swim' } })).body.uri as string;
    const code = (await rsvp(h, member, { eventUri: uri, status: 'going' })).body.ticketCode as string;
    // The host runs both events, and is standing at the wrong one.
    const wrongDoor = await h.request('POST', '/api/events/checkin', { token: host.token, body: { code, eventUri: other } });
    expect(wrongDoor.status).toBe(409);
    expect(wrongDoor.body.message).toBe('This ticket is for a different event.');
    expect(h.index.getRsvp(uri, member.did)?.checkedInAt).toBe(0);
    // Someone who does not host the event they name learns nothing about the ticket.
    expect((await h.request('POST', '/api/events/checkin', { token: member.token, body: { code, eventUri: other } })).status).toBe(403);
    const rightDoor = await h.request('POST', '/api/events/checkin', { token: host.token, body: { code, eventUri: uri } });
    expect(rightDoor.status).toBe(200);
    expect(h.index.getRsvp(uri, member.did)?.checkedInAt).toBe(h.clock.now);
  });

  test('event hosts without manageEvents may check in their event', async () => {
    const { h, host, member, guest, uri, invite } = await setup();
    await invite(guest);
    await h.request('PATCH', '/api/events', { token: host.token, body: { uri, hosts: [guest.did] } });
    const code = (await rsvp(h, member, { eventUri: uri, status: 'going' })).body.ticketCode as string;
    expect((await h.request('POST', '/api/events/checkin', { token: guest.token, body: { code } })).status).toBe(200);
    // Hosts must be group members.
    const outsider = await h.user('stranger');
    expect((await h.request('PATCH', '/api/events', { token: host.token, body: { uri, hosts: [outsider.did] } })).status).toBe(400);
  });
});

describe('what a share link keeps open, and to whom', () => {
  test('a host takes any guest off the list, and the link they came by then opens nothing', async () => {
    const { h, host, member, guest, uri, groupDid } = await setup();
    const token = h.index.getEvent(uri)!.shareToken;
    expect((await rsvp(h, guest, { shareToken: token, status: 'going' })).body.status).toBe('going');
    const remove = (by: TestUser, attendeeDid: string) =>
      h.request('POST', '/api/events/rsvp/remove', { token: by.token, body: { eventUri: uri, attendeeDid } });
    expect((await remove(member, guest.did)).status).toBe(403);
    // A member is removed from the group, not from one event.
    await rsvp(h, member, { eventUri: uri, status: 'going' });
    expect((await remove(host, member.did)).status).toBe(404);
    expect((await remove(host, guest.did)).status).toBe(200);
    expect(h.index.getRsvp(uri, guest.did)).toBeUndefined();
    expect(h.index.getTicket(uri, guest.did)).toBeUndefined();
    expect((await rsvp(h, guest, { shareToken: token, status: 'interested' })).status).toBe(404);
    expect((await rsvp(h, guest, { eventUri: uri, status: 'interested' })).status).toBe(404);
    // Members get the new link to share.
    const fresh = (await h.request('GET', '/api/events/share-link', { token: member.token, query: { uri } })).body.url as string;
    expect(fresh.endsWith(h.index.getEvent(uri)!.shareToken)).toBe(true);
    expect(h.index.getEvent(uri)!.groupDid).toBe(groupDid);
  });

  test('turning sharing off and on again makes a new link', async () => {
    const { h, host, guest, uri } = await setup();
    const token = h.index.getEvent(uri)!.shareToken;
    await h.request('PATCH', '/api/events', { token: host.token, body: { uri, shareable: false } });
    await h.request('PATCH', '/api/events', { token: host.token, body: { uri, shareable: true } });
    expect(h.index.getEvent(uri)!.shareToken).not.toBe(token);
    expect((await h.request('GET', `/api/events/shared/${token}`, { token: guest.token })).status).toBe(404);
    // An edit of anything else keeps the link.
    const now = h.index.getEvent(uri)!.shareToken;
    await h.request('PATCH', '/api/events', { token: host.token, body: { uri, name: 'Sunday pack walk' } });
    expect(h.index.getEvent(uri)!.shareToken).toBe(now);
  });

  test('an edit on its way does not un-cancel the event, nor write back what it did not change', async () => {
    const { h, host, uri } = await setup();
    const real = h.gateway.putEvent.bind(h.gateway);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let arrived!: () => void;
    const reached = new Promise<void>((resolve) => (arrived = resolve));
    let first = true;
    const written: { cancelled?: boolean }[] = [];
    // The edit's record reaches the host last, as a slow answer can make it.
    h.gateway.putEvent = async (input) => {
      if (first) {
        first = false;
        arrived();
        await gate;
      }
      written.push(input.record);
      return real(input);
    };
    const edit = h.request('PATCH', '/api/events', { token: host.token, body: { uri, name: 'Renamed' } });
    await reached;
    expect((await h.request('DELETE', '/api/events', { token: host.token, query: { uri } })).status).toBe(200);
    release();
    expect((await edit).status).toBe(200);
    expect(h.index.getEvent(uri)).toMatchObject({ name: 'Renamed', cancelled: true });
    // The record says so too, so the reconciler does not undo it.
    expect(written.at(-1)?.cancelled).toBe(true);
  });

  test('ten answers at once do not pass a capacity of two', async () => {
    const { h, host, uri, invite } = await setup({ capacity: 2 });
    const people: TestUser[] = [];
    for (let i = 0; i < 10; i++) {
      const u = await h.user(`p${i}`);
      await invite(u);
      people.push(u);
    }
    const answers = await Promise.all(people.map((u) => rsvp(h, u, { eventUri: uri, status: 'going' })));
    expect(answers.filter((a) => a.status === 200)).toHaveLength(2);
    expect(answers.filter((a) => a.status === 409).every((a) => a.body.message === 'This event is full.')).toBe(true);
    expect(h.index.listRsvps(uri).filter((r) => r.status === 'going')).toHaveLength(2);
    expect(h.index.getEvent(uri)!.goingCount).toBe(2);
    expect(h.index.getRsvp(uri, host.did)).toBeUndefined();
  });
});
