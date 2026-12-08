/**
 * A few flows against a real SpacetimeDB with the Dog Park module (`@dogpark/stdb/testing`), to
 * check the routes and the real `ServiceIndex` agree. Slow (it builds and publishes the module),
 * so it runs only with `STDB_E2E=1` and the `spacetime` CLI on PATH.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ServiceIndex } from '@dogpark/stdb';
import { createHarness, type Harness } from './testing/harness.ts';

const enabled = process.env.STDB_E2E === '1' && Bun.which('spacetime') !== null;

describe.skipIf(!enabled)('against SpacetimeDB', () => {
  let close: (() => Promise<void>) | undefined;
  let index: ServiceIndex;
  let h: Harness;

  beforeAll(async () => {
    const { startTestDatabase } = await import('@dogpark/stdb/testing');
    const { connectServiceIndex } = await import('@dogpark/stdb/service');
    const db = await startTestDatabase();
    index = await connectServiceIndex({ uri: db.uri, database: db.database, token: db.serviceToken });
    await index.ready();
    close = async () => {
      await index.close();
      await db.close();
    };
    h = await createHarness({ index });
    h.clock.now = Date.now();
  }, 180_000);

  afterAll(async () => {
    await close?.();
  });

  test('sign in, onboard, create a group, post, comment, mention', async () => {
    const owner = await h.user('owner');
    const member = await h.user('member');
    const groupDid = await h.group(owner, { name: 'E2E Dogs' });
    await h.join(member, groupDid);
    expect(index.getGroup(groupDid)?.memberCount).toBeGreaterThanOrEqual(2);
    const post = await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'First!' } });
    expect(post.status).toBe(200);
    expect((await index.getPost(post.body.uri))?.seq).toBe(1);
    const comment = await h.request('POST', '/api/comments', { token: owner.token, body: { postUri: post.body.uri, text: 'Welcome' } });
    expect(comment.status).toBe(200);
    expect((await index.getPost(post.body.uri))?.commentCount).toBe(1);
    expect((await index.getComment(comment.body.uri))?.depth).toBe(0);
  }, 60_000);

  test('the posting area and an event with a ticket and a check-in', async () => {
    const owner = await h.user('host2');
    const member = await h.user('walker2', { location: { latitude: 40.71, longitude: -74.0 } });
    const groupDid = await h.group(owner, { name: 'E2E Events' });
    await h.join(member, groupDid);
    await h.request('PATCH', `/api/groups/${groupDid}`, { token: owner.token, body: { area: { center: { latitude: 37.76, longitude: -122.42 }, radiusMeters: 5000, unit: 'km' } } });
    expect(JSON.parse(index.getGroup(groupDid)!.area).radiusMeters).toBe(5000);
    expect((await h.request('POST', '/api/posts', { token: member.token, body: { groupDid, text: 'hi' } })).body.error).toBe('OutsideArea');
    const event = await h.request('POST', '/api/events', {
      token: owner.token,
      body: { groupDid, name: 'Walk', startsAt: new Date(Date.now() + 86_400_000).toISOString(), timezone: 'UTC', showAttendees: true, shareable: true },
    });
    expect(event.status).toBe(200);
    const rsvp = await h.request('POST', '/api/events/rsvp', { token: member.token, body: { eventUri: event.body.uri, status: 'going' } });
    expect(rsvp.body.status).toBe('going');
    expect(index.getEvent(event.body.uri)?.goingCount).toBe(1);
    const checkin = await h.request('POST', '/api/events/checkin', { token: owner.token, body: { code: rsvp.body.ticketCode } });
    expect(checkin.status).toBe(200);
    const again = await h.request('POST', '/api/events/checkin', { token: owner.token, body: { code: rsvp.body.ticketCode } });
    expect(again.body.alreadyCheckedInAt).toBe(checkin.body.checkedInAt);
  }, 60_000);
});
