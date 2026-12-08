/**
 * The only place SQL text is built. SpacetimeDB subscribes to views with arguments through
 * `SELECT * FROM view(literal, ...)`, so every argument becomes a literal here: strings through
 * `sqlString`, numbers through `sqlU32`. Callers never write SQL by hand.
 */

import type { ViewArgs, ViewName } from './contract.ts';

/** Largest `limit` a paged view honours. Must equal `VIEW_LIMIT_MAX` in `spacetime/src/helpers.ts`. */
export const VIEW_LIMIT_MAX = 500;

/**
 * A SQL string literal. SpacetimeDB's SQL takes standard literals, where the only special
 * character is the quote itself, doubled to escape it; backslashes are ordinary. NUL is refused
 * because no DID, URI or ID contains one.
 */
export function sqlString(value: string): string {
  if (typeof value !== 'string') throw new TypeError('Expected a string.');
  if (value.includes('\0')) throw new RangeError('A SQL string cannot contain NUL.');
  return `'${value.replaceAll("'", "''")}'`;
}

/** A `u32` literal. Rejects anything that is not a whole number in range. */
export function sqlU32(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) throw new RangeError(`Not a u32: ${value}`);
  return String(value);
}

function call(view: string, args: string[] = []): string {
  return args.length === 0 ? `SELECT * FROM ${view}` : `SELECT * FROM ${view}(${args.join(', ')})`;
}

/** One builder per view in `Views`, taking that view's arguments. */
export const viewSql: { [V in ViewName]: (...args: ViewArgs<V>) => string } = {
  my_profile: () => call('my_profile'),
  my_memberships: () => call('my_memberships'),
  my_groups: () => call('my_groups'),
  my_invites: () => call('my_invites'),
  my_join_requests: () => call('my_join_requests'),
  group_by_did: (groupDid) => call('group_by_did', [sqlString(groupDid)]),
  group_roles: (groupDid) => call('group_roles', [sqlString(groupDid)]),
  group_members: (groupDid) => call('group_members', [sqlString(groupDid)]),
  group_join_requests: (groupDid) => call('group_join_requests', [sqlString(groupDid)]),
  group_invites: (groupDid) => call('group_invites', [sqlString(groupDid)]),
  home_posts: (perGroup) => call('home_posts', [sqlU32(perGroup)]),
  group_posts: (groupDid, limit) => call('group_posts', [sqlString(groupDid), sqlU32(limit)]),
  post_by_uri: (postUri) => call('post_by_uri', [sqlString(postUri)]),
  post_comments: (postUri) => call('post_comments', [sqlString(postUri)]),
  my_poll_votes: () => call('my_poll_votes'),
  my_channels: () => call('my_channels'),
  channel_messages: (channelId, limit) => call('channel_messages', [sqlString(channelId), sqlU32(limit)]),
  my_channel_reads: () => call('my_channel_reads'),
  my_events: () => call('my_events'),
  event_rsvps: (eventUri) => call('event_rsvps', [sqlString(eventUri)]),
  my_rsvps: () => call('my_rsvps'),
  my_tickets: () => call('my_tickets'),
  my_notifications: (limit) => call('my_notifications', [sqlU32(limit)]),
  my_notify_settings: () => call('my_notify_settings'),
  my_chats: () => call('my_chats'),
  my_chat_members: () => call('my_chat_members'),
  my_chat_keys: () => call('my_chat_keys'),
  chat_messages: (chatId, limit) => call('chat_messages', [sqlString(chatId), sqlU32(limit)]),
};

/** The SQL for one view subscription. */
export function viewQuery<V extends ViewName>(view: V, args: ViewArgs<V>): string {
  const build = viewSql[view] as (...a: readonly unknown[]) => string;
  return build(...args);
}

/** Public profile rows of the given DIDs, in queries of at most `perQuery` DIDs each. */
export function usersSql(dids: readonly string[], perQuery = 50): string[] {
  const unique = [...new Set(dids)];
  const out: string[] = [];
  for (let i = 0; i < unique.length; i += perQuery) {
    const where = unique
      .slice(i, i + perQuery)
      .map((did) => `did = ${sqlString(did)}`)
      .join(' OR ');
    out.push(`SELECT * FROM user WHERE ${where}`);
  }
  return out;
}

/** Point lookups the service index runs on tables it does not cache. */
export function rowByKeySql(table: 'post' | 'comment' | 'channel_message', uri: string): string {
  return `SELECT * FROM ${table} WHERE uri = ${sqlString(uri)}`;
}

/** Every row of one group or channel, on the same uncached tables. Both columns are indexed. */
export function rowsOfContainerSql(table: 'post' | 'comment' | 'channel_message', container: string): string {
  const column = table === 'channel_message' ? 'channelId' : 'groupDid';
  return `SELECT * FROM ${table} WHERE ${column} = ${sqlString(container)}`;
}

/** Every post by one author. `post.authorDid` is indexed. */
export function postsByAuthorSql(authorDid: string): string {
  return `SELECT * FROM post WHERE authorDid = ${sqlString(authorDid)}`;
}
