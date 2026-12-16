// Data seam for the signed-in shell: the person, their groups, chats and channels, unread counts.
import { chatPreview, channelPreviews, groupRow, userRow } from '#lib/social/data/adapt.ts';
import { social, live } from '#lib/social/data/client.ts';
import { clock } from '#lib/social/data/clock.svelte.ts';
import { retry } from '#lib/social/data/retry.ts';
import { session } from '#lib/social/data/session.svelte.ts';
import { currentCommunity } from '#lib/social/community.svelte.ts';
import type { LoadStatus } from '#lib/social/types.ts';

const groups = live(social.groups.mine);
const chats = live(social.chats.chats);
const channels = live(social.channels.mine);
const unread = live(social.notifications.unreadCount);

/** Chats and channels for the sidebar and the narrow Chats tab. */
export function inboxData() {
  return {
    get chats() {
      // On a community's own domain chats are refused (they are at its platform address), so none are listed.
      return currentCommunity()?.elsewhere ? [] : chats.current.data.map(chatPreview);
    },
    get channels() {
      return channelPreviews(channels.current.data);
    },
    get status(): LoadStatus {
      const c = currentCommunity()?.elsewhere ? 'ready' : chats.current.status;
      const ch = channels.current.status;
      return c === 'error' || ch === 'error' ? 'error' : c === 'loading' || ch === 'loading' ? 'loading' : 'ready';
    },
    get now() {
      return clock.now;
    },
    onretry: retry,
  };
}

export function shellData() {
  const inbox = inboxData();
  return {
    get me() {
      return userRow(session.me!);
    },
    get groups() {
      return groups.current.data.map((g) => groupRow(g.group));
    },
    get chats() {
      return inbox.chats;
    },
    get channels() {
      return inbox.channels;
    },
    get sidebarStatus() {
      return inbox.status;
    },
    /** Unread among the loaded notifications only; the badge caps at "9+", well inside that window. */
    get unreadNotifications() {
      return unread.current;
    },
    get now() {
      return clock.now;
    },
    searchPeople: (query: string) => social.profiles.search(query, 10),
  };
}
