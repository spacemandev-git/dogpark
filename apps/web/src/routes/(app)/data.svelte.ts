// Data seam for the signed-in shell: the person, their groups, chats and channels, unread counts.
import { chatPreview, channelPreviews, groupRow, userRow } from '#lib/data/adapt.ts';
import { dp, live } from '#lib/data/client.ts';
import { clock } from '#lib/data/clock.svelte.ts';
import { retry } from '#lib/data/retry.ts';
import { session } from '#lib/data/session.svelte.ts';
import type { LoadStatus } from '#lib/types.ts';

const groups = live(dp.groups.mine);
const chats = live(dp.chats.chats);
const channels = live(dp.channels.mine);
const unread = live(dp.notifications.unreadCount);

/** Chats and channels for the sidebar and the narrow Chats tab. */
export function inboxData() {
  return {
    get chats() {
      return chats.current.data.map(chatPreview);
    },
    get channels() {
      return channelPreviews(channels.current.data);
    },
    get status(): LoadStatus {
      const c = chats.current.status;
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
    searchPeople: (query: string) => dp.profiles.search(query, 10),
  };
}
