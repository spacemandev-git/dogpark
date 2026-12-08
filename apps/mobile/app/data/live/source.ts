/**
 * The live `DataSource`: every screen's view model built from `@dogpark/client-core`'s realtime
 * stores (SpacetimeDB views over the WebSocket) and, where there is no view, from the API. Each
 * screen store is made fresh when subscribed and again when "Try again" is tapped (`retryLive`),
 * so a failed subscription is really resubscribed.
 */

import { derived, readable, writable, type Readable } from 'svelte/store';
import { fanOut, personFrom, type ChannelGroup, type ChatSummary, type GroupDetail, type Loadable as CoreLoadable, type MyGroup } from '@dogpark/client-core';
import type { GroupPreview, MeResponse, NotifyScope, NotifySettingsByScope } from '@dogpark/shared';
import type { LocationPermission } from '@dogpark/client-core';
import { API_URL, dp } from './client.ts';
import { nativeClientPlatform } from './platform.ts';
import { onAppState } from '../../lib/native/lifecycle.ts';
import {
  channelMessageRow,
  channelRow,
  commentItems,
  eventItem,
  flairIndex,
  flairsOf,
  groupOfUri,
  groupRow,
  memberItem,
  meRow,
  notificationRow,
  NO_FLAIRS,
  postItem,
  roleRow,
  rsvpRow,
  sharedEventItem,
  stubGroupRow,
  summaryGroupRow,
  userRow,
  type FlairIndex,
} from './convert.ts';
import { themePreference } from '../../theme/mode.ts';
import { pushAvailable, pushPermission } from '../../lib/native/push.ts';
import type {
  ChannelItem,
  ChatsData,
  DataSource,
  GroupData,
  PersonData,
  E2eeState,
  GroupViewer,
  Loadable,
  MapConfig,
  Posting,
  Pager,
  PushPermission,
  SessionState,
  Source,
} from '../types.ts';

const APP_VERSION = '0.1.0';

/** A view-model mapper that cannot build its screen (the thing is gone or hidden) throws this. */
class Missing extends Error {}

const retryTick = writable(0);

/** "Try again": every live screen store resubscribes from scratch. */
export function retryLive(): void {
  retryTick.update((n) => n + 1);
}

/** Builds a screen store each time it is subscribed and on every retry. */
function live<T>(make: () => Readable<Loadable<T>>): Source<T> {
  return readable<Loadable<T>>({ status: 'loading' }, (set) => {
    let off: () => void = () => {};
    const offTick = retryTick.subscribe(() => {
      off();
      set({ status: 'loading' });
      off = make().subscribe(set);
    });
    return () => {
      offTick();
      off();
    };
  });
}

/** Maps a core store to a screen state, turning `Missing` into the screen's error. */
function screen<A, T>(store: Readable<A>, build: (value: A) => Loadable<T>): Readable<Loadable<T>> {
  return derived(store, (value): Loadable<T> => {
    try {
      return build(value);
    } catch (error) {
      if (error instanceof Missing) return { status: 'error', message: error.message };
      throw error;
    }
  });
}

function stateOf<T>(core: CoreLoadable<unknown>, value: () => T): Loadable<T> {
  if (core.status === 'error') return { status: 'error', message: core.error ?? 'Dog Park could not load this. Try again.' };
  if (core.status === 'loading') return { status: 'loading' };
  return { status: 'ready', value: value() };
}

/** A promise as a core loadable, for screens built on one API call. */
function fromPromise<T>(make: () => Promise<T>): Readable<CoreLoadable<T | null>> {
  return readable<CoreLoadable<T | null>>({ status: 'loading', data: null, error: null }, (set) => {
    let live = true;
    make().then(
      (data) => live && set({ status: 'ready', data, error: null }),
      (error: unknown) => live && set({ status: 'error', data: null, error: error instanceof Error ? error.message : 'Dog Park could not load this. Try again.' }),
    );
    return () => {
      live = false;
    };
  });
}

/** Follows the key `pick` takes from `outer`, re-making the inner store only when the key changes. */
function chain<A, B>(outer: Readable<A>, pick: (a: A) => string | null, make: (key: string) => Readable<B>): Readable<{ outer: A; inner: B | null }> {
  return readable<{ outer: A; inner: B | null }>(undefined as unknown as { outer: A; inner: B | null }, (set) => {
    let key: string | null = null;
    let current: A;
    let inner: B | null = null;
    let offInner: () => void = () => {};
    let started = false;
    const offOuter = outer.subscribe((value) => {
      current = value;
      const next = pick(value);
      if (next !== key) {
        offInner();
        inner = null;
        key = next;
        if (next !== null) {
          offInner = make(next).subscribe((b) => {
            inner = b;
            if (started) set({ outer: current, inner });
          });
        } else offInner = () => {};
      }
      set({ outer: current, inner });
    });
    started = true;
    set({ outer: current!, inner });
    return () => {
      offOuter();
      offInner();
    };
  });
}

function pager(hasMore: boolean, loadingMore: boolean, more: () => void): Pager {
  return { hasMore, loadingMore, more };
}

function myDid(): string {
  return dp.session.myDid ?? '';
}

// ----- Shared derived stores ----------------------------------------------------------------------

const myGroupDids = derived(dp.groups.mine, (s) => s.data.map((g) => g.group.did));

/** Every group I am in, in full (roles and members), for flairs and shared-group lists. */
function myGroupDetails(): Readable<ReadonlyMap<string, CoreLoadable<GroupDetail>>> {
  return fanOut(myGroupDids, (did) => dp.groups.group(did));
}

function flairMap(details: ReadonlyMap<string, CoreLoadable<GroupDetail>>): (groupDid: string) => FlairIndex {
  const cache = new Map<string, FlairIndex>();
  return (groupDid) => {
    let index = cache.get(groupDid);
    if (!index) {
      index = flairIndex(details.get(groupDid)?.data, groupDid);
      cache.set(groupDid, index);
    }
    return index;
  };
}

function groupRowsByDid(mine: readonly MyGroup[]) {
  return new Map(mine.map((g) => [g.group.did, groupRow(g.group)]));
}

const previews = new Map<string, Promise<GroupPreview>>();

/** A group's summary from the API, for groups the index does not show (private, not a member). */
function previewOf(did: string): Promise<GroupPreview> {
  let p = previews.get(did);
  if (!p) {
    p = dp.groups.preview(did);
    previews.set(did, p);
    p.catch(() => previews.delete(did));
  }
  return p;
}

function postingOf(detail: GroupDetail | null | undefined): Posting {
  // Until the group has loaded, let the composer show: the API refuses a write the area does not allow.
  if (!detail) return { allowed: true, reason: null, message: null };
  const p = detail.viewer.posting;
  return { allowed: p.allowed, reason: p.reason, message: p.message };
}

function viewerOf(detail: GroupDetail): GroupViewer {
  const v = detail.viewer;
  return { status: v.status, roles: v.roleIds, powers: v.powers, posting: postingOf(detail), assignableRoles: v.assignableRoles };
}

/**
 * The map tiles, through the API's proxy. Image views send no headers, so the URL carries the
 * media token as media URLs do; `me` is renewed hourly, which renews the token with it.
 */
function mapOf(me: MeResponse | null): MapConfig | null {
  if (!me?.map?.tileUrl) return null;
  const base = me.map.tileUrl.startsWith('/') ? `${API_URL}${me.map.tileUrl}` : me.map.tileUrl;
  const tileUrl = me.mediaToken ? `${base}${base.includes('?') ? '&' : '?'}t=${encodeURIComponent(me.mediaToken)}` : base;
  return { tileUrl, attribution: me.map.attribution, maxZoom: me.map.maxZoom };
}

function readyPosting(detail: CoreLoadable<GroupDetail> | null | undefined): Posting {
  return postingOf(detail?.status === 'ready' ? detail.data : null);
}

/** Whether Dog Park may read the location, refreshed when Settings opens and when the app comes back (from the phone's settings, say). */
export const locationAccess = writable<LocationPermission>('prompt');

export async function refreshLocationAccess(): Promise<void> {
  locationAccess.set(await nativeClientPlatform.location.permission());
}

onAppState((state) => {
  if (state === 'foreground') void refreshLocationAccess();
});

function e2eeOf(state: typeof dp.e2ee.state extends Readable<infer S> ? S : never): E2eeState {
  switch (state.status) {
    case 'needsSetup':
      return { status: 'needsSetup' };
    case 'locked':
      return { status: 'locked', hasBackup: state.hasBackup };
    case 'ready':
      return { status: 'ready' };
    default:
      return { status: 'loading' };
  }
}

/** This device's encrypted-chat state, for screens and for choosing between unlock and start over. */
export const e2ee: Readable<E2eeState> = derived(dp.e2ee.state, e2eeOf);

/**
 * True from finishing the profile step until the person sets up encrypted chat or skips it, so
 * onboarding stays on its last step. Accounts that already have a key never see that step.
 */
export const promptE2ee = writable(false);

/** Push permission as the settings screen shows it; refreshed when settings opens and after a request. */
export const pushState = writable<PushPermission>('undetermined');

export async function refreshPushState(): Promise<void> {
  pushState.set(pushAvailable() ? await pushPermission() : 'unavailable');
}

const session: Readable<SessionState> = derived([dp.session.session, dp.e2ee.state, promptE2ee], ([s, keys, prompt]): SessionState => {
  if (s.status === 'unknown') return { status: 'starting' };
  if (s.status === 'signedOut') return { status: 'signedOut', error: s.error };
  const me = meRow(s.me);
  if (!s.me.onboarded) return { status: 'onboarding', me, needsProfile: true };
  if (prompt && (keys.status === 'needsSetup' || keys.status === 'loading')) return { status: 'onboarding', me, needsProfile: false };
  return { status: 'signedIn', me };
});

// ----- Screens -----------------------------------------------------------------------------------

function channelItems(groups: readonly ChannelGroup[], only?: string): ChannelItem[] {
  return groups
    .filter((g) => !only || g.groupDid === only)
    .flatMap((g) => g.channels.map((c) => ({ channel: channelRow(c), group: g.group ? groupRow(g.group) : stubGroupRow(g.groupDid), unread: c.unread })));
}

function home(): Readable<Loadable<import('../types.ts').HomeData>> {
  const { feed, loadMore } = dp.feed.home();
  const all = derived(
    [feed, dp.channels.mine, dp.chats.chats, dp.groups.invites, myGroupDetails(), dp.events.myRsvps, dp.session.me],
    (values) => values,
  );
  return screen(all, ([f, channels, chats, invites, details, rsvps, me]) =>
    stateOf(f, () => {
      const flairs = flairMap(details);
      const did = me?.did ?? '';
      return {
        me: me ? meRow(me) : userRow(personFrom(did, undefined)),
        posts: f.data.posts.map((item) => postItem(item.post, item.group ? groupRow(item.group) : stubGroupRow(item.post.groupDid), flairs(item.post.groupDid))),
        postPager: pager(f.data.hasMore, f.loadingMore, loadMore),
        upcoming: f.data.events.slice(0, 5).map((e) => eventItem(e, did, rsvps.data.get(e.uri))),
        chats: chats.data.slice(0, 6),
        channels: channelItems(channels.data),
        pendingInvites: invites.data.length,
      };
    }),
  );
}

function groups(): Readable<Loadable<import('../types.ts').GroupsData>> {
  const requestGroups = fanOut(
    derived(dp.groups.myJoinRequests, (s) => s.data.map((r) => r.groupDid)),
    (did) => fromPromise(() => previewOf(did)),
  );
  return screen(derived([dp.groups.mine, dp.groups.invites, dp.groups.myJoinRequests, requestGroups], (v) => v), ([mine, invites, requests, requestGroupsMap]) =>
    stateOf(mine, () => ({
      mine: mine.data.map((g) => groupRow(g.group)),
      invites: invites.data.map((i) => ({
        invite: { id: `${i.groupDid}#${myDid()}`, groupDid: i.groupDid, memberDid: myDid(), invitedBy: i.invitedBy.did, message: i.message, createdAt: i.createdAt, expiresAt: i.expiresAt },
        group: i.group ? groupRow(i.group) : stubGroupRow(i.groupDid),
        invitedBy: userRow(i.invitedBy),
      })),
      pendingRequests: requests.data.map((request) => {
        const preview = requestGroupsMap.get(request.groupDid)?.data;
        return { request, group: preview ? summaryGroupRow(preview.group) : stubGroupRow(request.groupDid) };
      }),
    })),
  );
}

function group(did: string): Readable<Loadable<import('../types.ts').GroupData>> {
  const { posts, loadMore } = dp.feed.groupPosts(did);
  const preview = fromPromise(() => previewOf(did));
  const all = derived([dp.groups.group(did), posts, dp.events.list(did), dp.channels.mine, dp.events.myRsvps, preview, dp.session.me], (v) => v);
  return screen(all, ([detail, p, events, channels, rsvps, pre, me]): Loadable<GroupData> => {
    if (detail.status === 'error') return { status: 'error', message: detail.error ?? 'Dog Park could not load this group.' };
    if (detail.status === 'loading') return { status: 'loading' };
    const d = detail.data;
    let row = d.group ? groupRow(d.group) : null;
    if (!row) {
      if (pre.status === 'loading') return { status: 'loading' };
      if (!pre.data) throw new Missing(pre.error ?? 'This group was deleted, or you cannot see it.');
      row = summaryGroupRow(pre.data.group);
    }
    const viewer = viewerOf(d);
    const canRead = viewer.status === 'member' || row.visibility === 'public';
    if (canRead && p.status === 'error') return { status: 'error', message: p.error ?? 'Dog Park could not load the posts.' };
    if (canRead && p.status === 'loading') return { status: 'loading' };
    const flairs = flairIndex(d, did);
    const my = myDid();
    return {
      status: 'ready',
      value: {
        group: row!,
        viewer,
        area: d.group?.area ?? null,
        map: mapOf(me),
        posts: canRead ? p.data.posts.map((post) => postItem(post, row, flairs)) : [],
        postPager: pager(canRead && p.data.hasMore, p.loadingMore, loadMore),
        events: canRead ? [...events.data.upcoming, ...events.data.past].map((e) => eventItem(e, my, rsvps.data.get(e.uri))) : [],
        channels: channelItems(channels.data, did),
        members: d.members.map((m) => memberItem(did, m)),
        roles: d.roles.map((r) => roleRow(did, r)),
      },
    };
  });
}

function groupAdmin(did: string): Readable<Loadable<import('../types.ts').GroupAdminData>> {
  const { queue } = dp.moderation.queue(did);
  const all = derived([dp.groups.group(did), dp.groups.joinRequests(did), dp.groups.sentInvites(did), queue, dp.session.me], (v) => v);
  return screen(all, ([detail, requests, invites, mod, me]) =>
    stateOf(detail, () => {
      const d = detail.data;
      if (!d.group) throw new Missing('This group was deleted, or you cannot manage it.');
      const viewer = viewerOf(d);
      if (viewer.status !== 'member' || viewer.powers.length === 0) throw new Missing('You need an admin role in this group to manage it.');
      return {
        group: groupRow(d.group),
        viewer,
        area: d.group.area,
        map: mapOf(me),
        myLocation: me?.location ? { latitude: me.location.latitude, longitude: me.location.longitude } : null,
        roles: d.roles.map((r) => roleRow(did, r)),
        members: d.members.map((m) => memberItem(did, m)),
        // Each list needs its own power; a role without it just sees an empty list.
        joinRequests: requests.status === 'error' ? [] : requests.data.map((r) => ({
          request: { id: `${did}#${r.member.did}`, groupDid: did, memberDid: r.member.did, message: r.message, createdAt: r.createdAt },
          user: userRow(r.member),
        })),
        invites: invites.status === 'error' ? [] : invites.data.map((i) => ({
          invite: { id: `${did}#${i.member.did}`, groupDid: did, memberDid: i.member.did, invitedBy: i.invitedBy.did, message: i.message, createdAt: i.createdAt, expiresAt: i.expiresAt },
          user: userRow(i.member),
        })),
        modQueue: mod.status === 'error' ? [] : mod.data,
      };
    }),
  );
}

function post(uri: string): Readable<Loadable<import('../types.ts').PostData>> {
  const groupDid = groupOfUri(uri) ?? '';
  const all = derived([dp.feed.post(uri), dp.groups.group(groupDid)], (v) => v);
  return screen(all, ([thread, detail]) => {
    if (detail.status === 'loading') return { status: 'loading' };
    return stateOf(thread, () => {
      const t = thread.data;
      if (!t.post) throw new Missing('This post was deleted, or you cannot see it.');
      const d = detail.data;
      const flairs = d ? flairIndex(d, groupDid) : NO_FLAIRS;
      const row = d?.group ? groupRow(d.group) : stubGroupRow(groupDid);
      return {
        item: postItem(t.post, row, flairs),
        comments: commentItems(t.comments, flairs),
        viewer: { isMember: d?.viewer.status === 'member', canModerate: !!d?.viewer.can.moderate, did: myDid(), posting: postingOf(d) },
      };
    });
  });
}

function channel(id: string): Readable<Loadable<import('../types.ts').ChannelData>> {
  const { messages, loadOlder } = dp.channels.messages(id);
  const located = chain(dp.channels.mine, (s) => s.data.find((g) => g.channels.some((c) => c.id === id))?.groupDid ?? null, (did) => dp.groups.group(did));
  const all = derived([messages, located], (v) => v);
  return screen(all, ([m, { outer: mine, inner: detail }]) => {
    if (mine.status === 'loading' || m.status === 'loading') return { status: 'loading' };
    const g = mine.data.find((x) => x.channels.some((c) => c.id === id));
    const c = g?.channels.find((x) => x.id === id);
    if (!g || !c) {
      if (mine.status === 'error') return { status: 'error', message: mine.error ?? 'Dog Park could not load this channel.' };
      throw new Missing('This channel was removed, or you cannot read it.');
    }
    return stateOf(m, () => {
      const flairs = detail?.data ? flairIndex(detail.data, g.groupDid) : NO_FLAIRS;
      const people: Record<string, import('@dogpark/stdb').UserRow> = {};
      const flairMapOut: Record<string, import('@dogpark/stdb').RoleRow[]> = {};
      for (const msg of m.data.messages) {
        if (people[msg.author.did]) continue;
        people[msg.author.did] = userRow(msg.author);
        flairMapOut[msg.author.did] = flairsOf(flairs, msg.author.did);
      }
      return {
        channel: channelRow(c),
        group: g.group ? groupRow(g.group) : stubGroupRow(g.groupDid),
        messages: m.data.messages.map(channelMessageRow),
        people,
        flairs: flairMapOut,
        lastReadSeq: c.lastReadSeq,
        pager: pager(m.data.hasMore, m.loadingMore, loadOlder),
        viewer: { did: myDid(), canModerate: !!detail?.data.viewer.can.moderate, isMember: true, posting: readyPosting(detail) },
      };
    });
  });
}

function events(): Readable<Loadable<import('../types.ts').EventsData>> {
  return screen(derived([dp.events.list(), dp.events.myRsvps], (v) => v), ([list, rsvps]) =>
    stateOf(list, () => ({
      upcoming: list.data.upcoming.map((e) => eventItem(e, myDid(), rsvps.data.get(e.uri))),
      past: list.data.past.map((e) => eventItem(e, myDid(), rsvps.data.get(e.uri))),
    })),
  );
}

function eventStore(uri: string) {
  return dp.people.attach(
    dp.events.event(uri),
    (s) => s.data.event?.hosts ?? [],
    (s, users) => ({ s, hosts: (s.data.event?.hosts ?? []).map((did) => personFrom(did, users.get(did))) }),
  );
}

function event(uri: string): Readable<Loadable<import('../types.ts').EventData>> {
  const all = derived([eventStore(uri), dp.groups.memberships, dp.session.me], (v) => v);
  return screen(all, ([{ s, hosts }, memberships, me]) =>
    stateOf(s, () => {
      const d = s.data;
      if (!d.event) throw new Missing('This event was deleted, or you cannot see it.');
      const did = me?.did ?? '';
      const isAdmin = d.isAdmin;
      const visible = d.rsvps.filter((r) => isAdmin || r.status === 'going' || r.status === 'interested');
      return {
        item: eventItem(d.event, did, d.myRsvp),
        attendees: d.event.showAttendees || isAdmin ? visible.map((r) => ({ rsvp: rsvpRow(uri, r), user: userRow(r.attendee) })) : null,
        ticket: d.ticketCode ? { id: `${uri}#${did}`, eventUri: uri, attendeeDid: did, code: d.ticketCode, issuedAt: 0 } : null,
        hosts: hosts.map((h) => userRow(h)),
        viewer: { did, name: me?.displayName ?? '', isMember: memberships.data.some((m) => m.groupDid === d.event!.groupDid), isAdmin },
      };
    }),
  );
}

function eventAdmin(uri: string): Readable<Loadable<import('../types.ts').EventAdminData>> {
  return screen(dp.events.event(uri), (s) =>
    stateOf(s, () => {
      const d = s.data;
      if (!d.event) throw new Missing('This event was deleted, or you cannot see it.');
      if (!d.isAdmin) throw new Missing('Only the event’s hosts and the group’s event managers can see this.');
      return {
        item: eventItem(d.event, myDid(), d.myRsvp),
        attendees: d.rsvps.map((r) => ({ rsvp: rsvpRow(uri, r), user: userRow(r.attendee) })),
      };
    }),
  );
}

function sharedEvent(token: string): Readable<Loadable<import('../types.ts').SharedEventData>> {
  return screen(fromPromise(() => dp.events.sharedPreview(token)), (s) =>
    stateOf(s, () => {
      if (!s.data) throw new Missing('This event link no longer works.');
      // The API sends no viewer to someone signed out; this app only asks once signed in, but stays safe.
      const viewer = s.data.viewer ?? { isGroupMember: false, rsvp: null };
      return { item: sharedEventItem(s.data.event, myDid(), viewer.rsvp), viewer };
    }),
  );
}

function chats(): Readable<Loadable<import('../types.ts').ChatsData>> {
  return screen(derived([dp.chats.chats, e2ee], (v) => v), ([list, keys]): Loadable<ChatsData> => {
    if (keys.status !== 'ready') return keys.status === 'loading' ? { status: 'loading' } : { status: 'ready', value: { e2ee: keys, chats: [] } };
    return stateOf(list, () => ({ e2ee: keys, chats: list.data }));
  });
}

function chat(id: string): Readable<Loadable<import('../types.ts').ChatData>> {
  const { messages, loadOlder } = dp.chats.messages(id);
  const all = derived([dp.chats.chats, dp.chats.chat(id), messages, e2ee], (v) => v);
  return screen(all, ([list, summary, m, keys]) => {
    if (keys.status === 'loading') return { status: 'loading' };
    if (!summary) {
      if (list.status === 'ready') throw new Missing('This chat is gone, or you are no longer in it.');
      return list.status === 'error' ? { status: 'error', message: list.error ?? 'Dog Park could not load this chat.' } : { status: 'loading' };
    }
    const value = (): import('../types.ts').ChatData => ({
      e2ee: keys,
      chat: summary as ChatSummary,
      messages: keys.status === 'ready' ? m.data.messages : [],
      pager: pager(m.data.hasMore, m.loadingMore, loadOlder),
      myDid: myDid(),
    });
    if (keys.status !== 'ready') return { status: 'ready', value: value() };
    return stateOf(m, value);
  });
}

function safetyNumber(chatId: string): Readable<Loadable<import('../types.ts').SafetyData>> {
  return safetyView(dp.chats.safetyNumber(chatId), 'Safety numbers are for direct chats with someone who has set up encrypted chat. In a group chat, open a member to see yours with them.');
}

function safetyNumberWith(did: string): Readable<Loadable<import('../types.ts').SafetyData>> {
  return safetyView(dp.chats.safetyNumberWith(did), 'There is no safety number with yourself.');
}

function safetyView(store: ReturnType<typeof dp.chats.safetyNumberWith>, missing: string): Readable<Loadable<import('../types.ts').SafetyData>> {
  return screen(store, (s) =>
    stateOf(s, () => {
      if (!s.data) throw new Missing(missing);
      const { other, groups: digitGroups, keyChanged } = s.data;
      return { other: { did: other.did, name: other.displayName || other.handle, publicKey: other.e2eePublicKey }, groups: digitGroups, keyChanged };
    }),
  );
}

function notifications(): Readable<Loadable<import('../types.ts').NotificationsData>> {
  return screen(derived([dp.notifications.list, dp.groups.mine], (v) => v), ([list, mine]) =>
    stateOf(list, () => {
      const byDid = groupRowsByDid(mine.data);
      return {
        items: list.data.items.map((n) => ({ notification: notificationRow(n, myDid()), actor: n.actor ? userRow(n.actor) : null, group: byDid.get(n.groupDid) ?? null })),
        pager: pager(list.data.hasMore, list.loadingMore, () => dp.notifications.loadMore()),
      };
    }),
  );
}

function settings(): Readable<Loadable<import('../types.ts').SettingsData>> {
  void refreshPushState();
  void refreshLocationAccess();
  return derived([dp.session.me, e2ee, themePreference, pushState, locationAccess], ([me, keys, theme, push, access]): Loadable<import('../types.ts').SettingsData> => {
    if (!me) return { status: 'loading' };
    return { status: 'ready', value: { me: meRow(me), location: me.location, locationAccess: access, push, e2ee: keys, theme, appVersion: APP_VERSION } };
  });
}

function composeTargets(): Readable<Loadable<import('../types.ts').ComposeTarget[]>> {
  // Each group's detail knows the viewer's roles, which decide whether the area applies to them.
  return screen(derived([dp.groups.mine, myGroupDetails()], (v) => v), ([mine, details]) =>
    stateOf(mine, () => mine.data.map((g) => ({ group: groupRow(g.group), posting: readyPosting(details.get(g.group.did)) }))),
  );
}

function person(didOrHandle: string): Readable<Loadable<PersonData>> {
  const profile = fromPromise(() => dp.profiles.get(didOrHandle));
  // The profile has no chat key; the public `user` row does, and says whether a chat can start.
  // The lookup settles first so "cannot message" never flashes up while the row is on its way.
  const withRow = chain(profile, (p) => p.data?.user.did ?? null, (did) => {
    const fetched = fromPromise(() => dp.people.fetch([did]));
    const row = dp.people.attach(readable(did), (d) => [d], (d, users) => users.get(d) ?? null);
    return derived([fetched, row], ([f, r]) => ({ settled: f.status !== 'loading', row: r }));
  });
  const all = derived([withRow, myGroupDids, dp.events.myRsvps], (v) => v);
  return screen(all, ([{ outer: p, inner }, mine, rsvps]): Loadable<PersonData> => {
    if (p.status === 'error') return { status: 'error', message: p.error ?? 'Dog Park could not load this profile.' };
    if (p.status === 'loading' || !p.data || !inner?.settled) return { status: 'loading' };
    const { user, groups: publicGroups, events: upcoming, posts } = p.data;
    const me = myDid();
    const groupsByDid = new Map(publicGroups.map((g) => [g.did, summaryGroupRow(g)]));
    const groupFor = (did: string, name = 'A group') => groupsByDid.get(did) ?? stubGroupRow(did, name);
    const myGroups = new Set(mine);
    return {
      status: 'ready',
      value: {
        user: {
          did: user.did,
          handle: user.handle,
          displayName: user.displayName,
          avatarUrl: user.avatarUrl,
          bio: user.bio,
          e2eePublicKey: inner.row?.e2eePublicKey ?? '',
          createdAt: 0,
          updatedAt: 0,
        },
        groups: [...groupsByDid.values()],
        events: upcoming.map((e) => ({ ...sharedEventItem(e, me, rsvps.data.get(e.uri) ?? null), group: groupFor(e.groupDid, e.groupName) })),
        posts: posts.map((post) => ({ post, group: groupFor(post.groupDid) })),
        sharesGroup: publicGroups.some((g) => myGroups.has(g.did)),
        isMe: user.did === me,
        canMessage: !!inner.row?.e2eePublicKey,
      },
    };
  });
}

/** Settings with the defaults filled in, held back until the view has answered so a screen never shows defaults it then corrects. */
function notifySettings<S extends NotifyScope>(scope: S, target: string): Readable<Loadable<NotifySettingsByScope[S]>> {
  return screen(derived([dp.notifySettings.rows, dp.notifySettings.of(scope, target)], (v) => v), ([rows, settings]) => stateOf(rows, () => settings));
}

const badges = derived([dp.notifications.unreadCount, dp.chats.unreadTotal], ([notificationCount, chatCount]) => ({ notifications: notificationCount, chats: chatCount }));

export const liveSource: DataSource = {
  session,
  home: () => live(home),
  groups: () => live(groups),
  group: (did) => live(() => group(did)),
  groupAdmin: (did) => live(() => groupAdmin(did)),
  post: (uri) => live(() => post(uri)),
  channel: (id) => live(() => channel(id)),
  events: () => live(events),
  event: (uri) => live(() => event(uri)),
  eventAdmin: (uri) => live(() => eventAdmin(uri)),
  sharedEvent: (token) => live(() => sharedEvent(token)),
  notifySettings: (scope, target) => live(() => notifySettings(scope, target)),
  chats: () => live(chats),
  chat: (id) => live(() => chat(id)),
  notifications: () => live(notifications),
  settings: () => live(settings),
  composeTargets: () => live(composeTargets),
  person: (did) => live(() => person(did)),
  safetyNumber: (chatId) => live(() => safetyNumber(chatId)),
  safetyNumberWith: (did) => live(() => safetyNumberWith(did)),
  badges,
};

