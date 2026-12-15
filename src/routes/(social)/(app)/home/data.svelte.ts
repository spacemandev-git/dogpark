// Data seam for Home: the cross-group feed, upcoming events and the composer.
import type { UserRow } from '@dogpark/index';
import { addPeople, eventRow, groupRow, postRow } from '#lib/social/data/adapt.ts';
import { social, live } from '#lib/social/data/client.ts';
import { clock } from '#lib/social/data/clock.svelte.ts';
import { groupComposer, type LiveComposer } from '#lib/social/data/composer.svelte.ts';
import { postActions } from '#lib/social/data/content.ts';
import { flairsIn, groupViewFor } from '#lib/social/data/groups.svelte.ts';
import { retry } from '#lib/social/data/retry.ts';
import { session } from '#lib/social/data/session.svelte.ts';
import type { ComposerSubmit, GroupView } from '#lib/social/types.ts';

export function homeData() {
  const home = social.feed.home();
  const feed = live(home.feed);
  const mine = live(social.groups.mine);
  const rsvps = live(social.events.myRsvps);
  const kits = new Map<string, LiveComposer>();
  const kitFor = (groupDid: string) => {
    let kit = kits.get(groupDid);
    if (!kit) kits.set(groupDid, (kit = groupComposer({ groupDid })));
    return kit;
  };
  const posts = () => feed.current.data?.posts ?? [];

  return {
    get viewer() {
      return session.viewer!;
    },
    get people() {
      const map = new Map<string, UserRow>();
      addPeople(map, posts().map((i) => i.post.author));
      return map;
    },
    get feed() {
      return posts().flatMap((i) => (i.group ? [{ post: postRow(i.post), group: groupRow(i.group) }] : []));
    },
    get feedStatus() {
      return feed.current.status;
    },
    get hasMore() {
      return feed.current.data?.hasMore ?? false;
    },
    get loadingMore() {
      return feed.current.loadingMore;
    },
    get groups() {
      const map = new Map<string, GroupView>();
      for (const g of mine.current.data) {
        const view = groupViewFor(g.group.did);
        if (view) map.set(g.group.did, view);
      }
      return map;
    },
    flairsOf: (groupDid: string, did: string) => flairsIn(groupDid)(did),
    get events() {
      return (feed.current.data?.events ?? []).flatMap((e) => (e.group ? [{ event: eventRow(e), group: groupRow(e.group), rsvp: rsvps.current.data.get(e.uri) ?? null }] : []));
    },
    get eventsStatus() {
      return feed.current.status;
    },
    composer: kitFor,
    actions: postActions((uri) => posts().find((i) => i.post.uri === uri)?.post),
    get now() {
      return clock.now;
    },
    onpost: (groupDid: string, draft: ComposerSubmit) => kitFor(groupDid).submit(draft, (content) => social.feed.createPost(groupDid, content)),
    onloadmore: home.loadMore,
    onretry: retry,
  };
}
