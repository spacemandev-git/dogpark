// Data seams for a group's tabs: the board and its composer, events, channels and members.
import type { UserRow } from '@dogpark/stdb';
import { addPeople, channelRow, eventRow, memberViews, postRow } from '#lib/data/adapt.ts';
import { dp, live } from '#lib/data/client.ts';
import { clock } from '#lib/data/clock.svelte.ts';
import { groupComposer } from '#lib/data/composer.svelte.ts';
import { postActions } from '#lib/data/content.ts';
import { flairsIn, groupDetail } from '#lib/data/groups.svelte.ts';
import { retry } from '#lib/data/retry.ts';
import { session } from '#lib/data/session.svelte.ts';
import type { ComposerSubmit } from '#lib/types.ts';

export function postsTabData(did: string) {
  const board = dp.feed.groupPosts(did);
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
    onpost: (draft: ComposerSubmit) => composer.submit(draft, (content) => dp.feed.createPost(did, content)),
    onloadmore: board.loadMore,
    onretry: retry,
  };
}

export function eventsTabData(did: string) {
  const events = live(dp.events.list(did));
  const rsvps = live(dp.events.myRsvps);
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
  const mine = live(dp.channels.mine);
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
