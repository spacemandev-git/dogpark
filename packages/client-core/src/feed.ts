/**
 * Posts and comments: the home feed across my groups, one group's posts, one post with its thread,
 * and creating, editing and deleting them, with the group's posting area checked before the server
 * would refuse.
 */

import { derived, writable, type Readable } from 'svelte/store';
import {
  formatCount,
  LIMITS,
  type ContentInput,
  type Embed,
  type Facet,
  type MediaRef,
} from '@dogpark/shared';
import type { CommentRow, EventRow, PostRow } from '@dogpark/stdb';
import { ApiClientError } from './api.ts';
import { buildCommentTree, countComments, type CommentNode } from './comments.ts';
import { groupView, type GroupView, type Groups } from './groups.ts';
import { combine, switchOn, waitFor, type Loadable, type Paged, type RealtimeHub } from './live.ts';
import { parseEmbed, parseFacets, parseMedia } from './parse.ts';
import { personFrom, type People, type PeopleMap, type Person } from './people.ts';
import { eventView, type EventView } from './events.ts';
import { invalid, type Session } from './session.ts';

export const FEED_PAGE = 20;

export interface ContentView {
  uri: string;
  groupDid: string;
  author: Person;
  text: string;
  facets: Facet[];
  media: MediaRef[];
  embed: Embed | null;
  createdAt: number;
  /** 0 if never edited. */
  editedAt: number;
  /** Shown only to its author and moderators; the UI marks it as hidden. */
  hidden: boolean;
  isMine: boolean;
}

export interface PostView extends ContentView {
  seq: number;
  commentCount: number;
}

export interface CommentView extends ContentView {
  postUri: string;
  parentUri: string;
}

export interface FeedItem {
  post: PostView;
  /** Null while the group row loads. */
  group: GroupView | null;
}

export interface HomeFeed {
  posts: FeedItem[];
  /** Upcoming (and ongoing) events of my groups and events I RSVP'd to, soonest first. */
  events: EventView[];
  hasMore: boolean;
}

export interface PostThread {
  /** Null when the post does not exist or is not readable. */
  post: PostView | null;
  comments: CommentNode<CommentView>[];
  /** Comments shown in the tree. */
  commentCount: number;
}

export function postView(row: PostRow, users: PeopleMap, me: string | null): PostView {
  return {
    uri: row.uri,
    groupDid: row.groupDid,
    seq: row.seq,
    author: personFrom(row.authorDid, users.get(row.authorDid)),
    text: row.text,
    facets: parseFacets(row.text, row.facets),
    media: parseMedia(row.media),
    embed: parseEmbed(row.embed),
    createdAt: row.createdAt,
    editedAt: row.editedAt,
    commentCount: row.commentCount,
    hidden: row.hidden,
    isMine: row.authorDid === me,
  };
}

export function commentView(row: CommentRow, users: PeopleMap, me: string | null): CommentView {
  return {
    uri: row.uri,
    groupDid: row.groupDid,
    postUri: row.postUri,
    parentUri: row.parentUri,
    author: personFrom(row.authorDid, users.get(row.authorDid)),
    text: row.text,
    facets: parseFacets(row.text, row.facets),
    media: parseMedia(row.media),
    embed: parseEmbed(row.embed),
    createdAt: row.createdAt,
    editedAt: row.editedAt,
    hidden: row.hidden,
    isMine: row.authorDid === me,
  };
}

/**
 * Merges the per-group windows of `home_posts` into one time-ordered list. Pure, so it is tested
 * directly.
 *
 * Each group contributes its newest `perGroup` posts. Below the oldest post loaded from a group
 * that has more, that group's older posts are missing, so the merged list stops there: everything
 * shown is complete, and "load more" raises `perGroup` to reveal the rest.
 */
export function mergeHomeFeed(
  rows: readonly PostRow[],
  groups: ReadonlyMap<string, { postSeq: number }>,
  perGroup: number,
): { posts: PostRow[]; hasMore: boolean } {
  const byGroup = new Map<string, PostRow[]>();
  for (const row of rows) {
    const list = byGroup.get(row.groupDid);
    if (list) list.push(row);
    else byGroup.set(row.groupDid, [row]);
  }
  let cutoff = Number.NEGATIVE_INFINITY;
  let hasMore = false;
  for (const [groupDid, list] of byGroup) {
    const known = groups.get(groupDid);
    const maxSeq = Math.max(...list.map((r) => r.seq));
    const newest = known ? Math.max(known.postSeq, maxSeq) : maxSeq;
    const more = newest - perGroup > 0 && list.length > 0 && Math.min(...list.map((r) => r.seq)) > 1;
    if (!more) continue;
    hasMore = true;
    cutoff = Math.max(cutoff, Math.min(...list.map((r) => r.createdAt)));
  }
  const posts = rows.filter((r) => r.createdAt >= cutoff).sort(newestFirst);
  return { posts, hasMore };
}

function newestFirst(a: PostRow, b: PostRow): number {
  return b.createdAt - a.createdAt || (a.uri < b.uri ? 1 : a.uri > b.uri ? -1 : 0);
}

/** Validates content before anything is sent, with messages for the person. */
export function checkContent(input: ContentInput, maxText: number): ContentInput {
  const text = input.text.trim();
  const mediaIds = input.mediaIds ?? [];
  if (!text && mediaIds.length === 0 && !input.embed) throw invalid('Write something or attach a file first.');
  if (text.length > maxText) throw invalid(`That is too long: at most ${formatCount(maxText)} characters.`);
  if (mediaIds.length > LIMITS.attachmentsPerItem) throw invalid(`At most ${LIMITS.attachmentsPerItem} attachments.`);
  // Facets index into the text as written; only trim when the facets still line up.
  const out: ContentInput = { text: input.facets?.length ? input.text : text };
  if (input.facets?.length) out.facets = input.facets;
  if (mediaIds.length) out.mediaIds = mediaIds;
  if (input.embed) out.embed = input.embed;
  return out;
}

export class Feed {
  constructor(
    private readonly hub: RealtimeHub,
    private readonly session: Session,
    private readonly people: People,
    private readonly groups: Groups,
  ) {}

  /**
   * The home feed: posts of my groups merged by time, plus upcoming events. `loadMore()` raises the
   * per-group window; the list keeps showing while the bigger window loads (`loadingMore`).
   */
  home(): { feed: Readable<Paged<HomeFeed>>; loadMore: () => void } {
    const perGroup = writable(FEED_PAGE);
    const myGroups = this.hub.view('my_groups', []);
    const events = this.hub.view('my_events', []);
    const posts = switchOn(perGroup, (n) => derived(this.hub.view('home_posts', [n]), (s) => ({ ...s, data: { rows: s.data, n } })), { rows: [] as PostRow[], n: FEED_PAGE });
    const raw = derived([posts, myGroups, events, this.session.me], ([p, g, e, me]) => ({ p, g, e, me: me?.did ?? null }));
    const feed = this.people.attach(
      raw,
      ({ p }) => p.data.rows.map((r) => r.authorDid),
      ({ p, g, e, me }, users): Paged<HomeFeed> => {
        const groupsByDid = new Map(g.data.map((row) => [row.did, groupView(row)]));
        const merged = mergeHomeFeed(p.data.rows, groupsByDid, p.data.n);
        const now = Date.now();
        const status = [p.status, g.status, e.status].includes('error') ? 'error' : [p.status, g.status].includes('loading') ? 'loading' : 'ready';
        return {
          status,
          error: p.error ?? g.error ?? e.error,
          loadingMore: p.loadingMore,
          data: {
            posts: merged.posts.map((row) => ({ post: postView(row, users, me), group: groupsByDid.get(row.groupDid) ?? null })),
            events: upcoming(e.data, now).map((row) => eventView(row, groupsByDid.get(row.groupDid) ?? null)),
            hasMore: merged.hasMore,
          },
        };
      },
    );
    return { feed, loadMore: () => perGroup.update((n) => n + FEED_PAGE) };
  }

  /** One group's posts, newest first, with "load more". */
  groupPosts(groupDid: string): { posts: Readable<Paged<{ posts: PostView[]; hasMore: boolean }>>; loadMore: () => void } {
    const limit = writable(FEED_PAGE);
    const group = this.hub.view('group_by_did', [groupDid]);
    const rows = switchOn(limit, (n) => derived(this.hub.view('group_posts', [groupDid, n]), (s) => ({ ...s, data: { rows: s.data, n } })), { rows: [] as PostRow[], n: FEED_PAGE });
    const raw = derived([rows, group, this.session.me], ([r, g, me]) => ({ r, g, me: me?.did ?? null }));
    const posts = this.people.attach(
      raw,
      ({ r }) => r.data.rows.map((row) => row.authorDid),
      ({ r, g, me }, users) => {
        const sorted = r.data.rows.filter((row) => row.groupDid === groupDid).sort((a, b) => b.seq - a.seq);
        const postSeq = Math.max(g.data[0]?.postSeq ?? 0, sorted[0]?.seq ?? 0);
        const oldest = sorted[sorted.length - 1]?.seq ?? 0;
        return {
          status: r.status,
          error: r.error,
          loadingMore: r.loadingMore,
          data: { posts: sorted.map((row) => postView(row, users, me)), hasMore: postSeq - r.data.n > 0 && oldest > 1 },
        };
      },
    );
    return { posts, loadMore: () => limit.update((n) => n + FEED_PAGE) };
  }

  /** One post and its comment thread. */
  post(uri: string): Readable<Loadable<PostThread>> {
    const raw = combine([this.hub.view('post_by_uri', [uri]), this.hub.view('post_comments', [uri])] as const, ([posts, comments]) => ({ posts, comments }));
    const withMe = derived([raw, this.session.me], ([s, me]) => ({ s, me: me?.did ?? null }));
    return this.people.attach(
      withMe,
      ({ s }) => [...s.data.posts.map((p) => p.authorDid), ...s.data.comments.map((c) => c.authorDid)],
      ({ s, me }, users) => {
        const row = s.data.posts.find((p) => p.uri === uri);
        const comments = buildCommentTree(uri, s.data.comments.map((c) => commentView(c, users, me)));
        return { status: s.status, error: s.error, data: { post: row ? postView(row, users, me) : null, comments, commentCount: countComments(comments) } };
      },
    );
  }

  /**
   * Whether I may post in a group under its area and my last location, from the index, without
   * asking the server. Null when I am not a member (the server will say why).
   */
  async postingCheck(groupDid: string): Promise<{ allowed: boolean; message: string | null } | null> {
    const detail = await waitFor(this.groups.group(groupDid), (s) => s.status !== 'loading', 5_000).catch(() => null);
    const posting = detail?.data.viewer.posting;
    if (!posting || posting.reason === 'notMember') return null;
    return { allowed: posting.allowed, message: posting.message };
  }

  async createPost(groupDid: string, input: ContentInput): Promise<string> {
    const content = checkContent(input, LIMITS.postTextMax);
    const check = await this.postingCheck(groupDid);
    if (check && !check.allowed) throw new ApiClientError('OutsideArea', check.message ?? 'You cannot post in this group.', 0);
    return (await this.session.api.call('POST /api/posts', { body: { ...content, groupDid } })).uri;
  }

  async editPost(uri: string, input: ContentInput): Promise<void> {
    await this.session.api.call('PATCH /api/posts', { body: { ...checkContent(input, LIMITS.postTextMax), uri } });
  }

  async deletePost(uri: string): Promise<void> {
    await this.session.api.call('DELETE /api/posts', { query: { uri } });
  }

  async createComment(postUri: string, input: ContentInput & { parentUri?: string }): Promise<string> {
    const body = { ...checkContent(input, LIMITS.commentTextMax), postUri, ...(input.parentUri ? { parentUri: input.parentUri } : {}) };
    return (await this.session.api.call('POST /api/comments', { body })).uri;
  }

  async editComment(uri: string, input: ContentInput): Promise<void> {
    await this.session.api.call('PATCH /api/comments', { body: { ...checkContent(input, LIMITS.commentTextMax), uri } });
  }

  async deleteComment(uri: string): Promise<void> {
    await this.session.api.call('DELETE /api/comments', { query: { uri } });
  }
}

/** Events that have not ended, soonest first. An event with no end counts as ongoing for 6 hours. */
export function upcoming(rows: readonly EventRow[], now: number): EventRow[] {
  const SIX_HOURS = 6 * 60 * 60 * 1000;
  return rows
    .filter((e) => (e.endsAt || e.startsAt + SIX_HOURS) >= now)
    .sort((a, b) => a.startsAt - b.startsAt || a.uri.localeCompare(b.uri));
}

