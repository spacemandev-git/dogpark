// Unit tests for the web app's pure helpers: row parsing, embeds, comment trees, message grouping, formatting.
import { describe, expect, test } from 'bun:test';
import type { CommentRow, GroupRow, RoleRow } from '@dogpark/index';
import { buildCommentTree, countComments, VISUAL_DEPTH_MAX } from './comments.ts';
import { embedImageSrc, safePlayer } from './embed.ts';
import { eventWhen, fromLocalInput, initials, relativeTime, timeAgo, toLocalInput } from './format.ts';
import { groupMessages } from './messages.ts';
import { areaOf, flairsFor, parseEmbed, parseMedia, postingFor, powersFor } from './rows.ts';
import type { GroupView, Viewer } from './types.ts';
import { afterUnlockPath, chatPath, postPath, unlockPath } from './paths.ts';
import { retryDelay, RETRY_FIRST_DELAY_MS, RETRY_MAX_DELAY_MS } from './data/retry.ts';

describe('rows', () => {
  test('malformed JSON yields empty values', () => {
    expect(parseMedia('{nope')).toEqual([]);
    expect(parseMedia('[{"id":1}]')).toEqual([]);
    expect(parseEmbed('{"url":"javascript:alert(1)","kind":"link"}')).toBeNull();
  });
  test('area column parses leniently', () => {
    const area = { center: { latitude: 45.52, longitude: -122.64 }, radiusMeters: 3219, unit: 'mi' };
    expect(areaOf({ area: JSON.stringify(area) } as GroupRow)).toEqual(area as never);
    expect(areaOf({ area: '' } as GroupRow)).toBeNull();
    expect(areaOf({ area: '{"center":{"latitude":200,"longitude":0},"radiusMeters":1000,"unit":"mi"}' } as GroupRow)).toBeNull();
  });
  test('posting follows membership, the area and the manageGroup exemption', () => {
    const area = JSON.stringify({ center: { latitude: 45.52, longitude: -122.64 }, radiusMeters: 1000, unit: 'km' });
    const view = (powers: GroupView['powers'] = [], status: GroupView['status'] = 'member'): GroupView => ({
      group: { area } as GroupRow,
      roles: [],
      status,
      roleIds: [],
      powers,
    });
    const viewer = (location: Viewer['location']): Viewer => ({ user: {} as Viewer['user'], location, map: { tileUrl: '', attribution: '', maxZoom: 18 } });
    const near = { latitude: 45.521, longitude: -122.641, at: 0 };
    const far = { latitude: 45.6, longitude: -122.64, at: 0 };
    expect(postingFor(view(), viewer(near)).allowed).toBe(true);
    expect(postingFor(view(), viewer(far)).reason).toBe('outsideArea');
    expect(postingFor(view(), viewer(null)).reason).toBe('noLocation');
    expect(postingFor(view(['manageGroup']), viewer(null)).allowed).toBe(true);
    expect(postingFor(view([], 'none'), viewer(near)).reason).toBe('notMember');
    const given = { allowed: false, reason: 'outsideArea' as const, message: 'From the social client' };
    expect(postingFor({ ...view(), posting: given }, viewer(near))).toBe(given);
  });
  test('flairs skip the member role and colourless roles', () => {
    const role = (roleId: string, color: string, position: number, powers = '[]') =>
      ({ roleId, color, position, isBot: false, powers }) as RoleRow;
    const roles = [role('member', 'slate', 9), role('admin', 'lavender', 0, '["manageGroup","moderate"]'), role('greeter', '', 2)];
    expect(flairsFor(['member', 'admin', 'greeter'], roles).map((r) => r.roleId)).toEqual(['admin']);
    expect(powersFor(['admin'], roles)).toEqual(['manageGroup', 'moderate']);
  });
});

describe('embeds', () => {
  test('only allow-listed https players are used', () => {
    const base = { url: 'https://example.com', kind: 'video' as const };
    expect(safePlayer({ ...base, player: { url: 'https://www.youtube-nocookie.com/embed/x', width: 16, height: 9 } })?.url).toBe(
      'https://www.youtube-nocookie.com/embed/x',
    );
    expect(safePlayer({ ...base, player: { url: 'https://evil.example/embed', width: 1, height: 1 } })).toBeNull();
    expect(safePlayer({ ...base, player: { url: 'http://www.youtube.com/embed/x', width: 1, height: 1 } })).toBeNull();
    // The shared list: Loom plays; hosts the API never builds players on (and the CSP blocks) do not.
    expect(safePlayer({ ...base, player: { url: 'https://www.loom.com/embed/0123456789abcdef0123456789abcdef', width: 640, height: 360 } })?.url).toBe(
      'https://www.loom.com/embed/0123456789abcdef0123456789abcdef',
    );
    expect(safePlayer({ ...base, player: { url: 'https://www.youtube.com/embed/x', width: 1, height: 1 } })).toBeNull();
    expect(safePlayer({ ...base, player: { url: 'https://bandcamp.com/EmbeddedPlayer/track=1', width: 1, height: 1 } })).toBeNull();
  });
  test('preview images go through the proxy', () => {
    expect(embedImageSrc({ url: 'https://a.example', kind: 'link', image: 'https://img.example/a.png' })).toBe(
      '/api/embed/image?url=https%3A%2F%2Fimg.example%2Fa.png',
    );
  });
});

describe('comments', () => {
  test('nests replies and caps indentation', () => {
    const rows: CommentRow[] = [];
    let parent = '';
    for (let i = 0; i < 7; i++) {
      const uri = `c${i}`;
      rows.push({ uri, parentUri: parent, createdAt: i, depth: i } as CommentRow);
      parent = uri;
    }
    rows.push({ uri: 'orphan', parentUri: 'missing', createdAt: 99, depth: 1 } as CommentRow);
    const tree = buildCommentTree(rows);
    expect(tree.map((n) => n.comment.uri)).toEqual(['c0', 'orphan']);
    expect(countComments(tree)).toBe(8);
    let node = tree[0]!;
    while (node.children[0]) node = node.children[0];
    expect(node.indent).toBe(VISUAL_DEPTH_MAX);
  });
});

describe('messages', () => {
  test('groups by day and author run', () => {
    const now = new Date(2026, 11, 6, 12).getTime();
    const day1 = new Date(2026, 11, 5, 9).getTime();
    const msgs = [
      { seq: 1, authorDid: 'a', createdAt: day1 },
      { seq: 2, authorDid: 'a', createdAt: day1 + 60_000 },
      { seq: 3, authorDid: 'b', createdAt: day1 + 120_000 },
      { seq: 4, authorDid: 'b', createdAt: now - 1000 },
    ];
    const days = groupMessages(msgs, now);
    expect(days.map((d) => d.label)).toEqual(['Yesterday', 'Today']);
    expect(days[0]!.runs.map((r) => r.items.length)).toEqual([2, 1]);
  });
});

describe('format', () => {
  test('relative time', () => {
    const now = new Date(2026, 11, 6, 12).getTime();
    expect(relativeTime(now - 10_000, now)).toBe('just now');
    expect(relativeTime(now - 5 * 60_000, now)).toBe('5m');
  });
  test('initials', () => {
    expect(initials('Maya Okafor')).toBe('MO');
    expect(initials('  ')).toBe('?');
  });
  test('event time is shown in the event zone', () => {
    const start = Date.UTC(2026, 11, 13, 18, 0);
    expect(eventWhen(start, 0, 'America/Los_Angeles')).toContain('10:00');
    expect(toLocalInput(start, 'America/New_York')).toBe('2026-12-13T13:00');
  });
  test('a datetime-local value is read in the event zone', () => {
    expect(fromLocalInput('2026-12-13T13:00', 'America/New_York')).toBe(Date.UTC(2026, 11, 13, 18, 0));
    expect(fromLocalInput('2026-07-01T09:30', 'Europe/Berlin')).toBe(Date.UTC(2026, 6, 1, 7, 30));
    expect(fromLocalInput('', 'UTC')).toBeNaN();
  });
  test('post paths use the author and record key', () => {
    const uri = 'at:space/did:plc:group/space.dogpark.board/self/did:plc:alice/space.dogpark.post/3kabc';
    expect(postPath('dogs.groups.dogpark.space', uri)).toBe('/g/dogs.groups.dogpark.space/posts/did%3Aplc%3Aalice/3kabc');
  });
  test('unlocking returns to the chat it was asked from, and nowhere else', () => {
    const chat = chatPath('dm-ab12');
    expect(unlockPath(chat)).toBe('/chats/unlock?from=%2Fchats%2Fdm-ab12');
    expect(afterUnlockPath(new URL(`http://x${unlockPath(chat)}`).searchParams.get('from'))).toBe(chat);
    for (const from of [null, '', '/chats', '/chats/unlock', '/chats/new', '/chats/dm-ab12/members', '//evil.example/chats/x', 'https://evil.example/chats/x', '/home', '/chats/x?y=1', '/chats/a\\b']) {
      expect(afterUnlockPath(from)).toBe('/chats');
    }
  });
});

import { qrShape } from './qr.ts';
test('qr shape covers a version-appropriate grid', () => {
  const shape = qrShape('dogpark-ticket:abc123');
  expect(shape.size).toBeGreaterThanOrEqual(29);
  expect(shape.d.startsWith('M')).toBe(true);
});

describe('timeAgo', () => {
  test('reads as part of a sentence', () => {
    const now = Date.UTC(2026, 5, 15, 12);
    expect(timeAgo(now - 10_000, now)).toBe('just now');
    expect(timeAgo(now - 60_000, now)).toBe('1 minute ago');
    expect(timeAgo(now - 3 * 3_600_000, now)).toBe('3 hours ago');
    expect(timeAgo(now - 30 * 3_600_000, now)).toBe('yesterday');
    expect(timeAgo(now - 5 * 86_400_000, now)).toBe('5 days ago');
  });
});

describe('retryDelay', () => {
  test('waits a few seconds, then twice as long each time, up to a minute, give or take a tenth', () => {
    const middle = () => 0.5;
    expect([0, 1, 2, 3, 4, 5, 9].map((n) => retryDelay(n, middle))).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
    expect(retryDelay(0, () => 0)).toBe(RETRY_FIRST_DELAY_MS * 0.9);
    expect(retryDelay(20, () => 1)).toBe(RETRY_MAX_DELAY_MS * 1.1);
  });
});
