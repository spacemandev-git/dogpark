/** Tests for the app's pure logic. Run with `bun test` inside apps/mobile. */

import { describe, expect, test } from 'bun:test';
import type { CommentRow } from '@dogpark/stdb';
import { buildCommentTree, countComments, groupMessages, initials, parseEmbed, parseMedia, parseStringList } from './rows.ts';
import { parseAppUrl, parsePushPath, targetForNotification } from './links.ts';
import { multipartPieces, newBoundary } from './multipart.ts';
import { ago, agoPhrase, eventWhen, untilLabel } from './format.ts';
import { chatChoice, sameSettings } from './notify.ts';
import { CHAT_NOTIFY_DEFAULTS } from '@dogpark/shared';
import { buildStylesheet } from '../theme/stylesheet.ts';
import { qrMatrix } from './qr.ts';
import { fitWithin, sampleSizeFor } from './image-fit.ts';

const G = 'did:plc:group1';
const A = 'did:plc:alice';
const post = `at:space/${G}/space.dogpark.board/self/${A}/space.dogpark.post/3kabc`;

function comment(uri: string, parentUri: string, createdAt: number): CommentRow {
  return {
    uri, postUri: post, parentUri, groupDid: G, authorDid: A, text: uri, facets: '', media: '', embed: '',
    depth: 0, createdAt, editedAt: 0, hidden: false,
  };
}

describe('rows', () => {
  test('JSON columns survive garbage', () => {
    expect(parseStringList('not json')).toEqual([]);
    expect(parseStringList('["a",1,"b"]')).toEqual(['a', 'b']);
    expect(parseMedia('[{"id":"m1","kind":"image","mime":"image/png","size":3},{"id":2}]')).toHaveLength(1);
    expect(parseEmbed('{"url":"javascript:alert(1)"}')).toBeNull();
    expect(parseEmbed('{"url":"https://x.test","kind":"weird"}')?.kind).toBe('link');
  });

  test('comment tree nests, sorts and keeps orphans', () => {
    const tree = buildCommentTree([
      comment('c3', 'c1', 3),
      comment('c1', '', 1),
      comment('c2', '', 2),
      comment('c4', 'missing', 4),
      comment('c5', 'c3', 5),
    ]);
    expect(tree.map((n) => n.comment.uri)).toEqual(['c1', 'c2', 'c4']);
    expect(tree[0]!.children[0]!.children[0]!.comment.uri).toBe('c5');
    expect(countComments(tree)).toBe(5);
  });

  test('message grouping makes day dividers, unread divider and runs', () => {
    const t0 = new Date(2026, 11, 5, 9, 0).getTime();
    const msgs = [
      { seq: 1, authorDid: A, createdAt: t0 },
      { seq: 2, authorDid: A, createdAt: t0 + 60_000 },
      { seq: 3, authorDid: 'did:plc:bob', createdAt: t0 + 120_000 },
      { seq: 4, authorDid: 'did:plc:bob', createdAt: t0 + 86_400_000 },
    ];
    const blocks = groupMessages(msgs, 2, (ms) => new Date(ms).toDateString());
    expect(blocks.map((b) => b.kind)).toEqual(['day', 'run', 'unread', 'run', 'day', 'run']);
    // Read up to 1, then I sent 2: the divider waits for Bob's 3.
    const mine = groupMessages(msgs, 1, (ms) => new Date(ms).toDateString(), A);
    expect(mine.map((b) => b.kind)).toEqual(['day', 'run', 'unread', 'run', 'day', 'run']);
    expect(mine.findIndex((b) => b.kind === 'unread')).toBe(2);
  });

  test('initials', () => {
    expect(initials('Maya Okafor')).toBe('MO');
    expect(initials('rex')).toBe('RE');
    expect(initials('')).toBe('?');
  });
});

describe('links', () => {
  test('app URLs', () => {
    expect(parseAppUrl('dogpark://auth?code=abcDEF123456')).toEqual({ screen: 'auth', code: 'abcDEF123456' });
    expect(parseAppUrl('dogpark://e/Tok3n_abcdef')).toEqual({ screen: 'sharedEvent', token: 'Tok3n_abcdef' });
    expect(parseAppUrl('https://dogpark.space/e/Tok3n_abcdef')).toEqual({ screen: 'sharedEvent', token: 'Tok3n_abcdef' });
    expect(parseAppUrl('https://evil.test/e/Tok3n_abcdef')).toBeNull();
    expect(parseAppUrl('dogpark://auth?code=x')).toBeNull();
    expect(parseAppUrl('dogpark://dev/home')).toBeNull();
    expect(parseAppUrl('dogpark://dev/home?state=empty', true)).toEqual({ screen: 'dev', path: ['home'], query: { state: 'empty' } });
  });

  test('notification targets', () => {
    expect(targetForNotification({ kind: 'mention', subjectUri: post })).toEqual({ screen: 'post', uri: post });
    expect(targetForNotification({ kind: 'chatMessage', subjectUri: '0b6f7c1e-2d1a-4c55-9d1e-3f1f5f0e8a11' }).screen).toBe('chat');
    expect(targetForNotification({ kind: 'chatMessage', subjectUri: `dm-${'a1'.repeat(20)}` }).screen).toBe('chat');
    expect(parsePushPath(`/chats/dm-${'a1'.repeat(20)}`)).toEqual({ target: { screen: 'chat', id: `dm-${'a1'.repeat(20)}` } });
    const ev = `at:space/${G}/space.dogpark.events/self/${G}/space.dogpark.event/3kev`;
    for (const kind of ['eventReminder', 'eventUpdated', 'eventCancelled', 'eventRsvp']) {
      expect(targetForNotification({ kind, subjectUri: ev, groupDid: G })).toEqual({ screen: 'event', uri: ev });
    }
    expect(targetForNotification({ kind: 'post', subjectUri: post, groupDid: G })).toEqual({ screen: 'post', uri: post });
    expect(targetForNotification({ kind: 'joinRequest', groupDid: G })).toEqual({ screen: 'joinRequests', groupDid: G });
    const msg = `at:space/${G}/space.dogpark.channel/3kch/${A}/space.dogpark.message/3kmsg`;
    expect(targetForNotification({ kind: 'mention', subjectUri: msg })).toEqual({
      screen: 'channel',
      id: `at:space/${G}/space.dogpark.channel/3kch`,
    });
    expect(targetForNotification({ kind: 'mention', subjectUri: 'garbage' })).toEqual({ screen: 'notifications' });
  });

  test('push paths (apps/api/src/push/payload.ts)', () => {
    const resolve = (url: string) => {
      const p = parsePushPath(url);
      return 'groupHandle' in p ? { handle: p.groupHandle, target: p.target(G) } : p.target;
    };
    expect(resolve(`/g/walkers.groups.test/posts/${encodeURIComponent(A)}/3kabc`)).toEqual({ handle: 'walkers.groups.test', target: { screen: 'post', uri: post } });
    expect(resolve('/g/walkers.groups.test/channels/3kch')).toEqual({ handle: 'walkers.groups.test', target: { screen: 'channel', id: `at:space/${G}/space.dogpark.channel/3kch` } });
    expect(resolve('/g/walkers.groups.test/events/3kev')).toEqual({
      handle: 'walkers.groups.test',
      target: { screen: 'event', uri: `at:space/${G}/space.dogpark.events/self/${G}/space.dogpark.event/3kev` },
    });
    expect(resolve('/g/walkers.groups.test/admin/requests')).toEqual({ handle: 'walkers.groups.test', target: { screen: 'joinRequests', groupDid: G } });
    expect(resolve('/g/walkers.groups.test')).toEqual({ handle: 'walkers.groups.test', target: { screen: 'group', did: G } });
    expect(resolve('/chats/0b6f7c1e-2d1a-4c55-9d1e-3f1f5f0e8a11')).toEqual({ screen: 'chat', id: '0b6f7c1e-2d1a-4c55-9d1e-3f1f5f0e8a11' });
    expect(resolve('/chats')).toEqual({ screen: 'notifications' });
    expect(resolve('/g/x/posts/not-a-did/3k')).toEqual({ handle: 'x', target: { screen: 'group', did: G } });
    expect(resolve('/%E0%A4%A')).toEqual({ screen: 'notifications' });
  });
});

describe('multipart', () => {
  test('a body Bun parses back into the same fields and file', async () => {
    const bytes = new Uint8Array(3000).map((_, i) => (i * 7) % 256);
    const form = multipartPieces({ kind: 'group', id: G }, { field: 'file', name: 'dog "spot".jpg', type: 'image/jpeg', bytes }, newBoundary());
    const parsed = await new Response(new Blob(form.pieces as BlobPart[]), { headers: { 'content-type': form.contentType } }).formData();
    expect(parsed.get('kind')).toBe('group');
    expect(parsed.get('id')).toBe(G);
    const file = parsed.get('file') as File;
    expect(file.name).toBe('dog _spot_.jpg');
    expect(file.type).toBe('image/jpeg');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
  });
});

describe('format', () => {
  test('event times use the event zone', () => {
    const start = Date.UTC(2026, 11, 13, 18, 0);
    expect(eventWhen(start, start + 7_200_000, 'America/Los_Angeles')).toBe('Sun, Dec 13 · 10:00 AM – 12:00 PM PST');
    expect(eventWhen(start, 0, 'America/New_York')).toBe('Sun, Dec 13 · 1:00 PM EST');
  });
  test('ago', () => {
    expect(ago(1_000_000, 1_000_000 + 30_000)).toBe('now');
    expect(ago(0, 3 * 3600_000)).toBe('3h');
    expect(agoPhrase(1_000_000, 1_000_000 + 30_000)).toBe('just now');
    expect(agoPhrase(0, 3 * 3600_000)).toBe('3h ago');
    expect(agoPhrase(0, 30 * 86_400_000)).toMatch(/^on /);
  });
});

describe('theme', () => {
  test('stylesheet has both palettes and no shadows or gradients', () => {
    const css = buildStylesheet();
    expect(css).toContain('.ns-light .btn-primary');
    expect(css).toContain('.ns-dark .btn-primary');
    expect(css).not.toMatch(/box-shadow|gradient/);
  });
});

describe('qr', () => {
  test('matrix is square with finder patterns', () => {
    const m = qrMatrix('DP1.ticket.abc123');
    expect(m.length).toBeGreaterThanOrEqual(21);
    expect(m.every((row) => row.length === m.length)).toBe(true);
    expect(m[0]!.slice(0, 7).every(Boolean)).toBe(true);
  });
});

import { activeMentionQuery, insertMention, liveMentions } from './mentions.ts';

describe('mentions', () => {
  test('detects and inserts', () => {
    expect(activeMentionQuery('hi @pri')).toBe('pri');
    expect(activeMentionQuery('hi @')).toBe('');
    expect(activeMentionQuery('mail a@b')).toBeNull();
    expect(insertMention('hi @pri', 'priya.dogpark.space')).toBe('hi @priya.dogpark.space ');
    expect(liveMentions('hey @a.b', [{ handle: 'a.b', did: 'did:plc:a' }, { handle: 'c.d', did: 'did:plc:c' }])).toHaveLength(1);
  });
});

describe('wall clock conversion', () => {
  test('round-trips in a zone other than the device', async () => {
    const { fromWallClock, toWallClock, offsetMinutes } = await import('./format.ts');
    const w = { year: 2026, month: 12, day: 13, hour: 13, minute: 30 };
    const ms = fromWallClock(w, 'America/New_York');
    expect(new Date(ms).toISOString()).toBe('2026-12-13T18:30:00.000Z');
    expect(toWallClock(ms, 'America/New_York')).toEqual(w);
    expect(offsetMinutes(ms, 'America/Los_Angeles')).toBe(-480);
    // Summer time
    expect(new Date(fromWallClock({ year: 2026, month: 7, day: 4, hour: 9, minute: 0 }, 'America/Los_Angeles')).toISOString()).toBe('2026-07-04T16:00:00.000Z');
  });
});

describe('image fit', () => {
  test('fits within the box and never enlarges', () => {
    expect(fitWithin(4032, 3024, 4096)).toEqual({ width: 4032, height: 3024 });
    expect(fitWithin(800, 600, 4096)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(6000, 4000, 4096)).toEqual({ width: 4096, height: 2731 });
    expect(fitWithin(3024, 4032, 320)).toEqual({ width: 240, height: 320 });
    expect(fitWithin(4032, 3024, 320)).toEqual({ width: 320, height: 240 });
    expect(() => fitWithin(0, 10, 320)).toThrow();
  });

  test('subsamples only while both sides stay at or above the target', () => {
    expect(sampleSizeFor({ width: 4032, height: 3024 }, { width: 4032, height: 3024 })).toBe(1);
    expect(sampleSizeFor({ width: 4032, height: 3024 }, { width: 320, height: 240 })).toBe(8);
    expect(sampleSizeFor({ width: 8000, height: 6000 }, { width: 4096, height: 3072 })).toBe(1);
    expect(sampleSizeFor({ width: 12000, height: 9000 }, { width: 4096, height: 3072 })).toBe(2);
  });
});

describe('notification settings', () => {
  const now = new Date(2026, 11, 8, 10, 0).getTime();

  test('a chat choice reads the timed mute before the flag', () => {
    expect(chatChoice(false, CHAT_NOTIFY_DEFAULTS, now)).toEqual({ kind: 'all' });
    expect(chatChoice(false, { ...CHAT_NOTIFY_DEFAULTS, push: false }, now)).toEqual({ kind: 'badge' });
    expect(chatChoice(true, CHAT_NOTIFY_DEFAULTS, now)).toEqual({ kind: 'forever' });
    expect(chatChoice(true, { ...CHAT_NOTIFY_DEFAULTS, mutedUntil: now + 1000 }, now)).toEqual({ kind: 'timed', until: now + 1000 });
    // A timed mute that has run out is over.
    expect(chatChoice(false, { ...CHAT_NOTIFY_DEFAULTS, mutedUntil: now - 1 }, now)).toEqual({ kind: 'all' });
  });

  test('until labels', () => {
    expect(untilLabel(new Date(2026, 11, 8, 17, 0).getTime(), now)).toBe('5:00 PM');
    expect(untilLabel(new Date(2026, 11, 9, 9, 30).getTime(), now)).toBe('tomorrow at 9:30 AM');
    expect(untilLabel(new Date(2026, 11, 15, 17, 0).getTime(), now)).toBe('Tue, Dec 15 at 5:00 PM');
  });

  test('settings compare by value', () => {
    expect(sameSettings(CHAT_NOTIFY_DEFAULTS, { ...CHAT_NOTIFY_DEFAULTS })).toBe(true);
    expect(sameSettings(CHAT_NOTIFY_DEFAULTS, { ...CHAT_NOTIFY_DEFAULTS, push: false })).toBe(false);
  });
});

import { pollEndsIn, pollLeaders, pollOptionLabel, pollPercents, pollSummary } from './poll.ts';

describe('poll', () => {
  const now = 1_700_000_000_000;
  const poll = (votes: number[], myVote: number | null = null, endsAt = now + 5 * 3_600_000 + 1) => ({
    options: votes.map((v, i) => ({ text: `Option ${i + 1}`, votes: v })),
    total: votes.reduce((a, b) => a + b, 0),
    endsAt,
    myVote,
  });

  test('time left', () => {
    expect(pollEndsIn(now + 5 * 3_600_000 + 59_000, now)).toBe('Ends in 5h');
    expect(pollEndsIn(now + 12 * 60_000 + 5_000, now)).toBe('Ends in 12m');
    expect(pollEndsIn(now + 30_000, now)).toBe('Ends in under a minute');
  });

  test('summary while open and after', () => {
    expect(pollSummary(poll([1, 2]), now)).toBe('3 votes · Ends in 5h');
    expect(pollSummary(poll([1, 0], null, now), now)).toBe('Final results · 1 vote');
    expect(pollSummary(poll([0, 0], null, now - 1), now)).toBe('Final results · 0 votes');
  });

  test('percents and leaders', () => {
    expect(pollPercents(poll([0, 0]))).toEqual([0, 0]);
    expect(pollPercents(poll([1, 2]))).toEqual([33, 67]);
    expect([...pollLeaders(poll([2, 2, 1]))]).toEqual([0, 1]);
    expect(pollLeaders(poll([0, 0])).size).toBe(0);
  });

  test('screen reader labels', () => {
    expect(pollOptionLabel(poll([1, 2]), 0, true)).toBe('Option 1. Vote for this option');
    expect(pollOptionLabel(poll([1, 2], 1), 1, true)).toBe('Option 2, 2 votes, 67 percent, your vote');
    expect(pollOptionLabel(poll([1, 2], 1), 0, true)).toBe('Option 1, 1 vote, 33 percent. Change your vote to this');
    expect(pollOptionLabel(poll([1, 2], 1), 0, false)).toBe('Option 1, 1 vote, 33 percent');
  });
});
