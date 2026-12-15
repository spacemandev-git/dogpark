/** The signed-out front page shows only the community's own public, listed groups and public home posts. */

import { expect, test } from 'bun:test';
import { frontPage, type FrontGroupRow, type FrontPostRow } from './front.ts';

const group = (did: string, over: Partial<FrontGroupRow & { joinPolicy: string }> = {}): FrontGroupRow & { joinPolicy?: string } => ({
  did,
  handle: `${did}.test`,
  name: did,
  description: '',
  avatarUrl: '',
  visibility: 'public',
  listed: true,
  memberCount: 3,
  ...over,
});
const post = (groupDid: string, text: string, over: Partial<FrontPostRow> = {}): FrontPostRow => ({ uri: `at:${text}`, groupDid, text, authorName: 'A', createdAt: 1, hidden: false, ...over });

test('nothing from another community, nothing private, unlisted or hidden', () => {
  const bonfire = { homeGroupDid: 'home', groupDids: ['home', 'hikes', 'secret', 'quiet'] };
  const groups = [
    group('home', { joinPolicy: 'open' }),
    group('hikes'),
    group('secret', { visibility: 'private' }),
    group('quiet', { listed: false }),
    group('meadow-home'),
    group('plots'),
  ];
  const posts = [post('home', 'fire tonight'), post('home', 'removed', { hidden: true }), post('hikes', 'members only board'), post('meadow-home', 'other community'), post('secret', 'private')];
  const page = frontPage(bonfire, groups, posts);
  expect(page.home?.joinPolicy).toBe('open');
  expect(page.groups.map((g) => g.name)).toEqual(['hikes']);
  expect(page.posts.map((p) => p.text)).toEqual(['fire tonight']);
});

test('a private home group shows neither itself nor its posts', () => {
  const page = frontPage({ homeGroupDid: 'home', groupDids: ['home'] }, [group('home', { visibility: 'private' })], [post('home', 'inside')]);
  expect(page.home).toBeNull();
  expect(page.posts).toEqual([]);
});
