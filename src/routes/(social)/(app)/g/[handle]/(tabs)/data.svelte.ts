// Data seams for a group's tabs: the board and its composer, events, channels and members.
import type { UserRow } from '@dogpark/index';
import { addPeople, channelRow, eventRow, memberViews, postRow } from '#lib/social/data/adapt.ts';
import { live } from '#lib/social/data/client.ts';
import { clientFor, perClient } from '#lib/social/data/remote.svelte.ts';
import { clock } from '#lib/social/data/clock.svelte.ts';
import { groupComposer } from '#lib/social/data/composer.svelte.ts';
import { postActions } from '#lib/social/data/content.ts';
import { flairsIn, groupDetail } from '#lib/social/data/groups.svelte.ts';
import { retry } from '#lib/social/data/retry.ts';
import { session } from '#lib/social/data/session.svelte.ts';
import type { ComposerSubmit } from '#lib/social/types.ts';

export function postsTabData(did: string) {
  // A group added from elsewhere is read and written at its home.
  const social = clientFor(did);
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
    actions: postActions((uri) => list().find((p) => p.uri === uri), social),
    get now() {
      return clock.now;
    },
    onpost: (draft: ComposerSubmit) => composer.submit(draft, (content) => social.feed.createPost(did, content)),
    onloadmore: board.loadMore,
    onretry: retry,
  };
}

export function eventsTabData(did: string) {
  // A group added from elsewhere is read and written at its home.
  const social = clientFor(did);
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
  // A group added from elsewhere is read and written at its home.
  const social = clientFor(did);
  const mine = perClient(social, 'channels', () => live(social.channels.mine));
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

/**
 * A group's member list at any size: the live head, pages after it, and search by name or handle
 * on the server. `amend` shows this client's own role changes and removals on fetched pages.
 */
export function memberListData(did: string) {
  // A group added from elsewhere is read and written at its home.
  const social = clientFor(did);
  const list = social.groups.memberList(did);
  const state = live(list.state);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    get members() {
      return memberViews(did, state.current.members);
    },
    /** My own row, wherever it falls in the list. */
    get me() {
      const mine = state.current.me;
      return mine ? memberViews(did, [mine])[0]! : null;
    },
    get query() {
      return state.current.query;
    },
    get more() {
      return state.current.more;
    },
    get loading() {
      return state.current.loading;
    },
    get error() {
      return state.current.error;
    },
    get status() {
      return groupDetail(did).status;
    },
    /** Searches as the person types, a quarter second after they stop. */
    onsearch(q: string) {
      clearTimeout(timer);
      timer = setTimeout(() => void list.search(q), 250);
    },
    onmore() {
      void list.more();
    },
    amend(memberDid: string, roles: string[] | null) {
      list.amend(memberDid, roles);
    },
  };
}

export function membersTabData(did: string) {
  return memberListData(did);
}

export type MemberListData = ReturnType<typeof memberListData>;
