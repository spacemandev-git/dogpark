/**
 * The stand-in hub keeps the access rules the real one keeps (`src/lib/server/social/hub/views.ts`,
 * whose own tests hold the SQL to them): here, who sees an event's guest list, and closed groups.
 */

import { describe, expect, test } from 'bun:test';
import type { RsvpRow, ViewArgs, ViewName, ViewRow } from '@dogpark/index';
import { FakeServer } from './fake-realtime.ts';

const G = 'did:plc:group';
const HOST = 'did:plc:host';
const MEM = 'did:plc:mem';
const GUEST = 'did:plc:guest';
const E = `at:space/${G}/space.dogpark.event/e1`;

function seed(): FakeServer {
  const server = new FakeServer();
  server.write((t) => {
    t.group.push({ did: G, handle: 'g.test', name: 'G', description: '', avatarUrl: '', bannerUrl: '', visibility: 'private', joinPolicy: 'invite', listed: false, memberCount: 2, postSeq: 0, createdAt: 1, updatedAt: 1, area: '', createGroups: '' });
    for (const did of [HOST, MEM]) t.membership.push({ id: `${G}#${did}`, groupDid: G, memberDid: did, roles: '["member"]', joinedAt: 1, confirmed: true });
    t.event.push({ uri: E, groupDid: G, name: 'Dinner', description: '', bannerUrl: '', startsAt: 1, endsAt: 0, timezone: 'UTC', location: '', showAttendees: true, shareable: true, requiresApproval: false, capacity: 0, hosts: JSON.stringify([HOST]), shareToken: 'tok', createdBy: HOST, goingCount: 1, createdAt: 1, updatedAt: 1, cancelled: false });
    const rsvp = (attendeeDid: string, status: string, isGuest: boolean, checkedInAt = 0): RsvpRow => ({ id: `${E}#${attendeeDid}`, eventUri: E, attendeeDid, status, isGuest, updatedAt: 1, checkedInAt, checkedInBy: checkedInAt ? HOST : '' });
    t.rsvp.push(rsvp(MEM, 'going', false, 5), rsvp(GUEST, 'going', true));
  });
  return server;
}

/** What one subscription is first answered (the fake answers on the next tick, as a client would). */
async function rows<V extends ViewName>(server: FakeServer, me: string, view: V, args: ViewArgs<V>): Promise<ViewRow<V>[]> {
  return new Promise((resolve) => {
    const off = server.connect(me).subscribe(view, args, (r) => {
      resolve(r);
      queueMicrotask(off);
    });
  });
}

describe('event_rsvps', () => {
  test('a host removed from the group sees nothing; a guest asking or refused sees only their own; check-ins are the admins’', async () => {
    const server = seed();
    const who = async (me: string) => (await rows(server, me, 'event_rsvps', [E])).map((r) => r.attendeeDid);
    expect(await who(HOST)).toEqual([MEM, GUEST]);
    expect((await rows(server, GUEST, 'event_rsvps', [E])).find((r) => r.attendeeDid === MEM)?.checkedInAt).toBe(0);
    expect((await rows(server, MEM, 'event_rsvps', [E])).find((r) => r.attendeeDid === MEM)?.checkedInAt).toBe(5);
    server.write((t) => {
      t.membership = t.membership.filter((m) => m.memberDid !== HOST);
    });
    expect(await who(HOST)).toEqual([]);
    for (const status of ['requested', 'declined']) {
      server.write((t) => {
        t.rsvp.find((r) => r.attendeeDid === GUEST)!.status = status;
      });
      expect(await who(GUEST)).toEqual([GUEST]);
    }
  });
});

describe('closed groups', () => {
  test('a suspended community’s group shows nothing until it opens again, but stays among one’s groups', async () => {
    const server = seed();
    server.setClosed(G, true);
    expect(await rows(server, MEM, 'event_rsvps', [E])).toEqual([]);
    expect(await rows(server, MEM, 'my_events', [])).toEqual([]);
    expect(await rows(server, MEM, 'group_by_did', [G])).toEqual([]);
    expect((await rows(server, MEM, 'my_groups', [])).map((g) => g.did)).toEqual([G]);
    server.setClosed(G, false);
    expect((await rows(server, MEM, 'my_events', [])).map((e) => e.uri)).toEqual([E]);
  });
});
