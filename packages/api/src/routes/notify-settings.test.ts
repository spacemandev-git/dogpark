/**
 * Tests for notification settings: the route that sets them, and what they change. New posts
 * reach those who ask for them, event changes and RSVPs reach the people they concern, and event
 * reminders follow each person's `remindBefore`. The in-memory index applies the levels as
 * `ServiceIndex.notify` documents, which the Postgres index must do the same way.
 */

import { describe, expect, test } from 'bun:test';
import { NSID, utf8Length } from '@dogpark/shared';
import type { NotificationRow } from '@dogpark/index';
import { createReminders } from '../push/reminders.ts';
import { createHarness, type Harness, type TestUser } from '../testing/harness.ts';

const EVENT = {
  name: 'Saturday pack walk',
  startsAt: '2026-06-06T17:00:00.000Z',
  timezone: 'America/Los_Angeles',
  showAttendees: true,
  shareable: true,
};
const STARTS = Date.parse(EVENT.startsAt);
const MIN = 60_000;

const put = (h: Harness, u: TestUser, body: Record<string, unknown>) => h.request('PUT', '/api/notify-settings', { token: u.token, body });

async function setup() {
  const h = await createHarness();
  const owner = await h.user('owner');
  const amy = await h.user('amy');
  const ben = await h.user('ben');
  const outsider = await h.user('outsider');
  const groupDid = await h.group(owner, { visibility: 'public', joinPolicy: 'open' });
  await h.join(amy, groupDid);
  await h.join(ben, groupDid);
  return { h, owner, amy, ben, outsider, groupDid };
}

const of = (h: Harness, kind: string): NotificationRow[] => h.index.notifications.filter((n) => n.kind === kind);

describe('PUT /api/notify-settings', () => {
  test('validates scope, target and settings', async () => {
    const { h, amy, groupDid } = await setup();
    expect((await put(h, amy, { scope: 'planet', target: groupDid, settings: {} })).status).toBe(400);
    expect((await put(h, amy, { scope: 'group', target: 'x'.repeat(1025), settings: {} })).status).toBe(400);
    expect((await put(h, amy, { scope: 'group', target: '', settings: {} })).status).toBe(400);
    expect((await put(h, amy, { scope: 'group', target: groupDid, settings: { posts: 'loud' } })).status).toBe(400);
    expect((await put(h, amy, { scope: 'group', target: groupDid, settings: 'push' })).status).toBe(400);
    expect((await put(h, amy, { scope: 'event', target: groupDid, settings: { remindBefore: 7 } })).status).toBe(400);
    expect((await put(h, amy, { scope: 'chat', target: 'c1', settings: { mutedUntil: -1 } })).status).toBe(400);
    expect(h.index.getNotifySetting(amy.did, 'group', groupDid)).toBeUndefined();
  });

  test('only for a group, chat or event the caller belongs to, or a public group', async () => {
    const { h, owner, amy, outsider, groupDid } = await setup();
    // A public group's mentions can reach someone outside it, so they can turn those off; a private
    // group's cannot, and it answers as if it did not exist.
    expect((await put(h, outsider, { scope: 'group', target: groupDid, settings: { mentions: 'off' } })).status).toBe(200);
    const hidden = await h.group(owner, { visibility: 'private', joinPolicy: 'invite', listed: false });
    expect((await put(h, outsider, { scope: 'group', target: hidden, settings: { mentions: 'off' } })).status).toBe(404);
    expect((await put(h, outsider, { scope: 'group', target: 'did:plc:nothing', settings: {} })).status).toBe(404);
    expect((await put(h, amy, { scope: 'chat', target: 'chat-1', settings: { push: false } })).status).toBe(404);
    h.index.chatMembers.set('chat-1#' + amy.did, {
      id: `chat-1#${amy.did}`, chatId: 'chat-1', memberDid: amy.did, role: 'member', addedBy: '', joinedAt: 0, joinedSeq: 0, lastReadSeq: 0, muted: false,
    });
    expect((await put(h, amy, { scope: 'chat', target: 'chat-1', settings: { push: false } })).status).toBe(200);
    expect(h.index.getNotifySetting(amy.did, 'chat', 'chat-1')?.settings).toBe('{"push":false,"mutedUntil":0,"showSender":true}');

    const uri = (await h.request('POST', '/api/events', { token: owner.token, body: { groupDid, ...EVENT } })).body.uri as string;
    expect((await put(h, amy, { scope: 'event', target: uri, settings: { remindBefore: 15 } })).status).toBe(200);
    expect((await put(h, outsider, { scope: 'event', target: uri, settings: { remindBefore: 15 } })).status).toBe(404);
    expect((await put(h, amy, { scope: 'event', target: 'at://nothing', settings: {} })).status).toBe(404);
    // A guest who answered through the share link is reminded too, so may choose when.
    const token = h.index.getEvent(uri)!.shareToken;
    await h.request('POST', '/api/events/rsvp', { token: outsider.token, body: { shareToken: token, status: 'interested' } });
    expect((await put(h, outsider, { scope: 'event', target: uri, settings: { remindBefore: 1440 } })).status).toBe(200);
  });

  test('stores what differs; settings equal to the defaults delete the row', async () => {
    const { h, amy, groupDid } = await setup();
    expect((await put(h, amy, { scope: 'group', target: groupDid, settings: { posts: 'push', unknown: 1 } })).status).toBe(200);
    expect(h.index.getNotifySetting(amy.did, 'group', groupDid)?.settings).toBe(
      '{"posts":"push","comments":"push","mentions":"push","events":"push","requests":"push"}',
    );
    expect((await put(h, amy, { scope: 'group', target: groupDid, settings: { posts: 'off', comments: 'push' } })).status).toBe(200);
    expect(h.index.getNotifySetting(amy.did, 'group', groupDid)).toBeUndefined();
  });
});

describe('what the settings change', () => {
  test('off keeps nothing; app keeps the row without a push', async () => {
    const { h, owner, amy, ben, groupDid } = await setup();
    await put(h, amy, { scope: 'group', target: groupDid, settings: { events: 'off' } });
    await put(h, ben, { scope: 'group', target: groupDid, settings: { events: 'app' } });
    const pushed: string[] = [];
    h.index.onNotification((row) => pushed.push(row.recipientDid));
    await h.request('POST', '/api/events', { token: owner.token, body: { groupDid, ...EVENT } });
    expect(of(h, 'eventCreated').map((n) => n.recipientDid)).toEqual([ben.did]);
    expect(pushed).toEqual([]);
  });

  test('a new post reaches members who asked for every post, once, and never its author', async () => {
    const { h, owner, amy, ben, groupDid } = await setup();
    const cal = await h.user('cal');
    await h.join(cal, groupDid);
    await put(h, amy, { scope: 'group', target: groupDid, settings: { posts: 'push' } });
    await put(h, ben, { scope: 'group', target: groupDid, settings: { posts: 'app' } });
    await put(h, owner, { scope: 'group', target: groupDid, settings: { posts: 'push' } });
    // Ben is mentioned as well as following: he hears of it once, as the mention.
    const text = `Walk at 5 @${ben.handle}`;
    const at = text.indexOf('@');
    const facets = [{ index: { byteStart: utf8Length(text.slice(0, at)), byteEnd: utf8Length(text) }, features: [{ $type: NSID.mention, did: ben.did }] }];
    const created = await h.request('POST', '/api/posts', { token: owner.token, body: { groupDid, text, facets } });
    expect(created.status).toBe(200);
    expect(of(h, 'post').map((n) => [n.recipientDid, n.subjectUri])).toEqual([[amy.did, created.body.uri]]);
    expect(of(h, 'mention').map((n) => n.recipientDid)).toEqual([ben.did]);
    // Cal kept the default (posts off) and hears nothing.
    expect(h.index.notifications.some((n) => n.recipientDid === cal.did)).toBe(false);
  });

  test('changes and cancellation reach those going or interested; the host hears of new RSVPs', async () => {
    const { h, owner, amy, ben, groupDid } = await setup();
    const cal = await h.user('cal');
    await h.join(cal, groupDid);
    const uri = (await h.request('POST', '/api/events', { token: owner.token, body: { groupDid, ...EVENT } })).body.uri as string;
    const rsvp = (u: TestUser, status: string) => h.request('POST', '/api/events/rsvp', { token: u.token, body: { eventUri: uri, status } });
    await rsvp(amy, 'going');
    await rsvp(ben, 'interested');
    await rsvp(cal, 'declined');
    await rsvp(owner, 'going');
    // Saying the same again is not news.
    await rsvp(amy, 'going');
    expect(of(h, 'eventRsvp').map((n) => [n.recipientDid, n.actorDid, n.subjectUri, n.groupDid, n.preview])).toEqual([
      [owner.did, amy.did, uri, groupDid, 'Going: Saturday pack walk'],
      [owner.did, ben.did, uri, groupDid, 'Interested: Saturday pack walk'],
    ]);

    expect((await h.request('PATCH', '/api/events', { token: owner.token, body: { uri, name: 'Sunday pack walk' } })).status).toBe(200);
    const updated = of(h, 'eventUpdated');
    expect(updated.map((n) => n.recipientDid).sort()).toEqual([amy.did, ben.did].sort());
    expect(updated.every((n) => n.preview === 'Sunday pack walk' && n.actorDid === owner.did)).toBe(true);
    // Ben turns event updates off for this event.
    await put(h, ben, { scope: 'event', target: uri, settings: { updates: 'off' } });
    expect((await h.request('DELETE', '/api/events', { token: owner.token, query: { uri } })).status).toBe(200);
    expect(of(h, 'eventCancelled').map((n) => [n.recipientDid, n.subjectUri])).toEqual([[amy.did, uri]]);
  });
});

describe('event reminders', () => {
  test('sent once, when each person asked for it, and not at all for 0', async () => {
    const { h, owner, amy, ben, groupDid } = await setup();
    const cal = await h.user('cal');
    await h.join(cal, groupDid);
    const uri = (await h.request('POST', '/api/events', { token: owner.token, body: { groupDid, ...EVENT } })).body.uri as string;
    const cancelled = (await h.request('POST', '/api/events', { token: owner.token, body: { groupDid, ...EVENT, name: 'Off' } })).body.uri as string;
    for (const [u, status] of [[amy, 'going'], [ben, 'interested'], [cal, 'going']] as const) {
      await h.request('POST', '/api/events/rsvp', { token: u.token, body: { eventUri: uri, status } });
      await h.request('POST', '/api/events/rsvp', { token: u.token, body: { eventUri: cancelled, status } });
    }
    await h.request('DELETE', '/api/events', { token: owner.token, query: { uri: cancelled } });
    await put(h, ben, { scope: 'event', target: uri, settings: { remindBefore: 15 } });
    await put(h, cal, { scope: 'event', target: uri, settings: { remindBefore: 0 } });

    const reminders = createReminders(h.deps);
    const at = async (ms: number) => {
      h.clock.now = ms;
      await reminders.tick();
      return of(h, 'eventReminder').map((n) => n.recipientDid);
    };
    expect(await at(STARTS - 61 * MIN)).toEqual([]);
    expect(await at(STARTS - 60 * MIN)).toEqual([amy.did]);
    expect(await at(STARTS - 59 * MIN)).toEqual([amy.did]);
    expect(await at(STARTS - 10 * MIN)).toEqual([amy.did, ben.did]);
    expect(await at(STARTS + 60 * MIN)).toEqual([amy.did, ben.did]);
    const sent = of(h, 'eventReminder');
    expect(sent[0]).toMatchObject({ actorDid: '', groupDid, subjectUri: uri, preview: 'Saturday pack walk starts in 1 hour' });
    expect(sent[1]!.preview).toBe('Saturday pack walk starts in 15 minutes');
  });

  test('a reminder due before the sweep started is not sent', async () => {
    const { h, owner, amy, groupDid } = await setup();
    const uri = (await h.request('POST', '/api/events', { token: owner.token, body: { groupDid, ...EVENT } })).body.uri as string;
    await h.request('POST', '/api/events/rsvp', { token: amy.token, body: { eventUri: uri, status: 'going' } });
    h.clock.now = STARTS - 30 * MIN;
    const reminders = createReminders(h.deps);
    h.clock.now = STARTS - 5 * MIN;
    await reminders.tick();
    expect(of(h, 'eventReminder')).toEqual([]);
  });
});
