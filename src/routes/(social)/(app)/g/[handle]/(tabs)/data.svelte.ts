// Data seams for a group's tabs: the board and its composer, events, channels and members.
import type { UserRow } from '@dogpark/index';
import { addPeople, channelRow, eventRow, memberViews, postRow } from '#lib/social/data/adapt.ts';
import { social, live } from '#lib/social/data/client.ts';
import { clock } from '#lib/social/data/clock.svelte.ts';
import { groupComposer } from '#lib/social/data/composer.svelte.ts';
import { postActions } from '#lib/social/data/content.ts';
import { flairsIn, groupDetail } from '#lib/social/data/groups.svelte.ts';
import { retry } from '#lib/social/data/retry.ts';
import { session } from '#lib/social/data/session.svelte.ts';
import type { ComposerSubmit } from '#lib/social/types.ts';

export function postsTabData(did: string) {
  const board = social.feed.groupPosts(did);
  const posts = live(board.posts);
  const composer = groupComposer({ groupDid: did });
  const list = () => posts.current.data?.posts ?? [];
  return {
    get viewer() {
      return session.viewer!;
    },
    get people() {
      const map = new Map<string, UserRow>();
      addPeople(map, list().map((p) => p.author));
      return map;
    },
    get posts() {
      return list().map(postRow);
    },
    get status() {
      return posts.current.status;
    },
    get hasMore() {
      return posts.current.data?.hasMore ?? false;
    },
    get loadingMore() {
      return posts.current.loadingMore;
    },
    get flairsOf() {
      return flairsIn(did);
    },
    composer,
    actions: postActions((uri) => list().find((p) => p.uri === uri)),
    get now() {
      return clock.now;
    },
    onpost: (draft: ComposerSubmit) => composer.submit(draft, (content) => social.feed.createPost(did, content)),
    onloadmore: board.loadMore,
    onretry: retry,
  };
}

export function eventsTabData(did: string) {
  const events = live(social.events.list(did));
  const rsvps = live(social.events.myRsvps);
  return {
    get events() {
      const { upcoming, past } = events.current.data;
      return [...upcoming, ...past].map(eventRow);
    },
    rsvpOf: (uri: string) => rsvps.current.data.get(uri) ?? null,
    get status() {
      return events.current.status;
    },
    get now() {
      return clock.now;
    },
    onretry: retry,
  };
}

export function channelsTabData(did: string) {
  const mine = live(social.channels.mine);
  const channels = () => mine.current.data.find((g) => g.groupDid === did)?.channels ?? [];
  return {
    get channels() {
      return channels().map(channelRow);
    },
    unreadOf: (id: string) => channels().find((c) => c.id === id)?.unread ?? 0,
    get status() {
      return mine.current.status;
    },
    get now() {
      return clock.now;
    },
  };
}

export function membersTabData(did: string) {
  return {
    get members() {
      return memberViews(did, groupDetail(did).data.members);
    },
    get status() {
      return groupDetail(did).status;
    },
  };
}
