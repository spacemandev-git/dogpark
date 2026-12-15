/** Feed merging and load-more, the comment tree, and the posting-area pre-check. */

import { describe, expect, test } from 'bun:test';
import { LIMITS, type LatLng } from '@dogpark/shared';
import type { CommentRow, GroupRow, PostRow } from '@dogpark/index';
import { buildCommentTree, MAX_COMMENT_DEPTH, type CommentNode } from './comments.ts';
import { mergeHomeFeed, type HomeFeed } from './feed.ts';
import { isApiError } from './api.ts';
import type { Paged } from './live.ts';
import { createChatCrypto } from './chat/crypto-adapter.ts';
import { FakeBackend } from './testing/fake-backend.ts';

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

const ME = 'did:plc:me';
const A = 'did:plc:groupa';
const B = 'did:plc:groupb';

function groupRow(did: string, postSeq: number, extra: Partial<GroupRow> = {}): GroupRow {
  return { did, handle: `${did.slice(8)}.groups.test`, name: did.slice(8), description: '', avatarUrl: '', bannerUrl: '', visibility: 'private', joinPolicy: 'open', listed: true, memberCount: 1, postSeq, createdAt: 1, updatedAt: 1, area: '', createGroups: '', ...extra };
}

function postRow(groupDid: string, seq: number, createdAt: number): PostRow {
  return { uri: `at:space/${groupDid}/space.dogpark.board/self/${ME}/space.dogpark.post/${groupDid.slice(8)}-${seq}`, groupDid, seq, authorDid: ME, text: `${groupDid} ${seq}`, facets: '', media: '', embed: '', createdAt, editedAt: 0, commentCount: 0, hidden: false, poll: '', pollTally: '' };
}

describe('mergeHomeFeed', () => {
  // A is busy: 30 posts, one a minute recently. B is quiet: 3 old posts.
  const aPosts = Array.from({ length: 30 }, (_, i) => postRow(A, i + 1, 1_000_000 + (i + 1) * 60_000));
  const bPosts = [postRow(B, 1, 100), postRow(B, 2, 200), postRow(B, 3, 1_000_000 + 25 * 60_000 + 1)];
  const groups = new Map([
    [A, { postSeq: 30 }],
    [B, { postSeq: 3 }],
  ]);
  const window = (perGroup: number) => [...aPosts.filter((p) => p.seq > 30 - perGroup), ...bPosts.filter((p) => p.seq > 3 - perGroup)];

  test('stops where a group with more posts would leave a gap, newest first', () => {
    const { posts, hasMore } = mergeHomeFeed(window(10), groups, 10);
    expect(hasMore).toBe(true);
    // A's window is seq 21..30; anything older than A #21 could be missing A posts, so B #1 and #2 wait.
    expect(posts.map((p) => p.uri.split('/').pop())).toEqual(['groupa-30', 'groupa-29', 'groupa-28', 'groupa-27', 'groupa-26', 'groupb-3', 'groupa-25', 'groupa-24', 'groupa-23', 'groupa-22', 'groupa-21']);
  });

  test('a bigger window shows everything once no group has more', () => {
    const { posts, hasMore } = mergeHomeFeed(window(40), groups, 40);
    expect(hasMore).toBe(false);
    expect(posts.length).toBe(33);
    expect(posts.at(-1)!.uri.endsWith('groupb-1')).toBe(true);
  });

  test('ties in time are ordered by URI so the order is stable', () => {
    const same = [postRow(A, 1, 5), postRow(B, 1, 5)];
    const one = mergeHomeFeed(same, new Map(), 10).posts.map((p) => p.uri);
    const two = mergeHomeFeed([...same].reverse(), new Map(), 10).posts.map((p) => p.uri);
    expect(one).toEqual(two);
  });
});

function comment(uri: string, parent: string, createdAt: number, postUri = 'post'): CommentRow & { uri: string } {
  return { uri, postUri, parentUri: parent, groupDid: A, authorDid: ME, text: uri, facets: '', media: '', embed: '', depth: 0, createdAt, editedAt: 0, hidden: false };
}

function shape(nodes: CommentNode<CommentRow>[]): unknown[] {
  return nodes.map((n) => [n.comment ? n.uri : `(missing ${n.uri})`, n.depth, ...(n.children.length ? [shape(n.children)] : [])]);
}

describe('buildCommentTree', () => {
  test('nests replies and orders siblings by time, then URI', () => {
    const tree = buildCommentTree('post', [comment('c2', '', 20), comment('c1', '', 10), comment('r2', 'c1', 30), comment('r1b', 'c1', 25), comment('r1a', 'c1', 25)]);
    expect(shape(tree)).toEqual([['c1', 0, [['r1a', 1], ['r1b', 1], ['r2', 1]]], ['c2', 0]]);
  });

  test('replies to a missing parent hang under one placeholder, placed by its oldest reply', () => {
    const tree = buildCommentTree('post', [comment('a', '', 50), comment('x', 'gone', 40), comment('y', 'gone', 60), comment('z', 'x', 70)]);
    expect(shape(tree)).toEqual([['(missing gone)', 0, [['x', 1, [['z', 2]]], ['y', 1]]], ['a', 0]]);
  });

  test('ignores comments of other posts and cuts parent loops', () => {
    const tree = buildCommentTree('post', [comment('a', 'b', 1), comment('b', 'a', 2), comment('other', '', 3, 'other-post')]);
    expect(shape(tree)).toEqual([['a', 0, [['b', 1]]]]);
  });

  test(`caps nesting at ${LIMITS.commentDepthMax} levels and attaches deeper replies to the deepest allowed parent`, () => {
    const rows = [comment('d0', '', 0)];
    for (let i = 1; i <= 12; i++) rows.push(comment(`d${i}`, `d${i - 1}`, i));
    const tree = buildCommentTree('post', rows);
    let node = tree[0]!;
    const depths: number[] = [node.depth];
    while (node.children.length === 1) {
      node = node.children[0]!;
      depths.push(node.depth);
    }
    // d0..d6 nest one per level; d7..d12 are all replies at the deepest level under d6, in order.
    expect(depths).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(node.uri).toBe('d6');
    expect(node.children.map((c) => [c.uri, c.depth, c.children.length])).toEqual(
      ['d7', 'd8', 'd9', 'd10', 'd11', 'd12'].map((u) => [u, MAX_COMMENT_DEPTH, 0]),
    );
  });
});

const AREA = JSON.stringify({ center: { latitude: 45.5152, longitude: -122.6784 }, radiusMeters: 8047, unit: 'mi' });
const INSIDE = { latitude: 45.52, longitude: -122.68 };
const OUTSIDE = { latitude: 47.606, longitude: -122.332 };

async function signedIn(location: LatLng | null, groupExtra: Partial<GroupRow> = {}) {
  const backend = new FakeBackend();
  backend.addUser(ME, 'me.test', 'Me', location);
  backend.server.write((t) => {
    t.group.push(groupRow(A, 0, groupExtra));
    t.membership.push({ id: `${A}#${ME}`, groupDid: A, memberDid: ME, roles: '["member"]', joinedAt: 1, confirmed: true });
  });
  let posted = 0;
  backend.routes.set('POST /api/posts', (did, req) => {
    posted++;
    const body = req.json as { groupDid: string; text: string };
    const seq = backend.server.nextSeq(body.groupDid);
    const row = { ...postRow(body.groupDid, seq, seq * 1000), text: body.text, authorDid: did! };
    backend.server.write((t) => {
      t.post.push(row);
      t.group.find((g) => g.did === body.groupDid)!.postSeq = seq;
    });
    return { body: { uri: row.uri } };
  });
  const person = backend.person(ME, createChatCrypto());
  await person.social.init();
  await tick();
  return { backend, social: person.social, platform: person.platform, posted: () => posted };
}

describe('Feed', () => {
  test('the group\'s area is checked before anything is sent', async () => {
    const { social, posted } = await signedIn(OUTSIDE, { area: AREA });
    const error = await social.feed.createPost(A, { text: 'hello' }).catch((e: unknown) => e);
    expect(isApiError(error, 'OutsideArea')).toBe(true);
    expect((error as Error).message).toContain('within 5 mi of its area');
    expect(posted()).toBe(0);
    // The same decision is on the group store, for the composer to show up front.
    let posting: unknown = null;
    const off = social.groups.group(A).subscribe((s) => (posting = s.data.viewer.posting));
    await tick();
    expect(posting).toMatchObject({ allowed: false, reason: 'outsideArea' });
    off();
  });

  test('without a location the area keeps me read-only until I share one', async () => {
    const { social, posted, platform } = await signedIn(null, { area: AREA });
    expect(isApiError(await social.feed.createPost(A, { text: 'hi' }).catch((e: unknown) => e), 'OutsideArea')).toBe(true);
    platform.locationPermission = 'granted';
    platform.position = { latitude: 45.520123, longitude: -122.680456 };
    expect(await social.session.shareLocation()).toBe('shared');
    await tick();
    await social.feed.createPost(A, { text: 'hi' });
    expect(posted()).toBe(1);
  });

  test('a post that passes the rule is sent and appears in the home feed, with load more', async () => {
    const { social, posted, backend } = await signedIn(INSIDE, { area: AREA });
    for (let i = 0; i < 25; i++) await social.feed.createPost(A, { text: `post ${i}` });
    expect(posted()).toBe(25);
    const { feed, loadMore } = social.feed.home();
    let state: Paged<HomeFeed> | null = null;
    const off = feed.subscribe((s) => (state = s));
    await tick();
    await tick();
    expect(state!.status).toBe('ready');
    expect(state!.data.posts.length).toBe(20);
    expect(state!.data.hasMore).toBe(true);
    expect(state!.data.posts[0]!.post.text).toBe('post 24');
    expect(state!.data.posts[0]!.post.author.displayName).toBe('Me');
    expect(state!.data.posts[0]!.group?.name).toBe('groupa');
    loadMore();
    await tick();
    await tick();
    expect(state!.data.posts.length).toBe(25);
    expect(state!.data.hasMore).toBe(false);
    off();
    await tick();
    expect(backend.server.openSubscriptions('home_posts')).toBe(0);
  });

  test('a group feed reports hasMore from the group sequence', async () => {
    const { social } = await signedIn(INSIDE);
    for (let i = 0; i < 22; i++) await social.feed.createPost(A, { text: `p${i}` });
    const { posts, loadMore } = social.feed.groupPosts(A);
    let s: { posts: unknown[]; hasMore: boolean } | null = null;
    const off = posts.subscribe((v) => (s = v.data));
    await tick();
    await tick();
    expect(s!.posts.length).toBe(20);
    expect(s!.hasMore).toBe(true);
    loadMore();
    await tick();
    await tick();
    expect(s!.posts.length).toBe(22);
    expect(s!.hasMore).toBe(false);
    off();
  });

  test('content is checked before sending', async () => {
    const { social, posted } = await signedIn(INSIDE);
    await expect(social.feed.createPost(A, { text: '   ' })).rejects.toMatchObject({ code: 'InvalidRequest' });
    await expect(social.feed.createPost(A, { text: 'x'.repeat(LIMITS.postTextMax + 1) })).rejects.toMatchObject({ code: 'InvalidRequest' });
    expect(posted()).toBe(0);
  });
});
