/**
 * Per-subscription row selection. The SDK keeps one row cache per view, shared by every
 * subscription to that view whatever its arguments, so `connectRealtime` passes each view's cache
 * through the selector here to recover exactly the rows of one (view, arguments) pair.
 *
 * Each selector mirrors what the module's view returns for those arguments. For paged views the
 * module returns the newest `limit` rows the caller may see, so the newest `limit` rows of the
 * shared cache (which only ever holds rows the caller may see) are the same set.
 */

import type { ViewArgs, ViewName, ViewRow } from './contract.ts';
import { VIEW_LIMIT_MAX } from './sql.ts';

type Selector<V extends ViewName> = (rows: ViewRow<V>[], args: ViewArgs<V>) => ViewRow<V>[];

function capped(limit: number): number {
  return Math.min(Math.max(0, Math.floor(limit)), VIEW_LIMIT_MAX);
}

/** The `limit` rows with the highest `seq`, per value of `key`. */
function newestBy<R extends { seq: number }>(rows: R[], limit: number, key: (row: R) => string): R[] {
  const want = capped(limit);
  const groups = new Map<string, R[]>();
  for (const row of rows) {
    const k = key(row);
    const list = groups.get(k);
    if (list) list.push(row);
    else groups.set(k, [row]);
  }
  const out: R[] = [];
  for (const list of groups.values()) {
    list.sort((a, b) => b.seq - a.seq);
    out.push(...list.slice(0, want));
  }
  return out;
}

const all = <R>(rows: R[]): R[] => rows;

export const viewSelectors: { [V in ViewName]: Selector<V> } = {
  my_profile: all,
  my_memberships: all,
  my_groups: all,
  my_invites: all,
  my_join_requests: all,
  group_by_did: (rows, [groupDid]) => rows.filter((r) => r.did === groupDid),
  group_roles: (rows, [groupDid]) => rows.filter((r) => r.groupDid === groupDid),
  group_members: (rows, [groupDid]) => rows.filter((r) => r.groupDid === groupDid),
  group_join_requests: (rows, [groupDid]) => rows.filter((r) => r.groupDid === groupDid),
  group_invites: (rows, [groupDid]) => rows.filter((r) => r.groupDid === groupDid),
  home_posts: (rows, [perGroup]) => newestBy(rows, perGroup, (r) => r.groupDid),
  group_posts: (rows, [groupDid, limit]) =>
    newestBy(
      rows.filter((r) => r.groupDid === groupDid),
      limit,
      () => '',
    ),
  post_by_uri: (rows, [postUri]) => rows.filter((r) => r.uri === postUri),
  post_comments: (rows, [postUri]) => rows.filter((r) => r.postUri === postUri),
  my_poll_votes: all,
  my_channels: all,
  channel_messages: (rows, [channelId, limit]) =>
    newestBy(
      rows.filter((r) => r.channelId === channelId),
      limit,
      () => '',
    ),
  my_channel_reads: all,
  my_events: all,
  event_rsvps: (rows, [eventUri]) => rows.filter((r) => r.eventUri === eventUri),
  my_rsvps: all,
  my_tickets: all,
  my_notifications: (rows, [limit]) =>
    [...rows].sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)).slice(0, capped(limit)),
  my_notify_settings: all,
  my_chats: all,
  my_chat_members: all,
  my_chat_keys: all,
  chat_messages: (rows, [chatId, limit]) =>
    newestBy(
      rows.filter((r) => r.chatId === chatId),
      limit,
      () => '',
    ),
};

/** Applies the selector of `view`. */
export function selectRows<V extends ViewName>(view: V, rows: ViewRow<V>[], args: ViewArgs<V>): ViewRow<V>[] {
  return viewSelectors[view](rows, args);
}

/** The generated-bindings accessor of a view or reducer: `group_posts` → `groupPosts`. */
export function accessorName(name: string): string {
  return name.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}
