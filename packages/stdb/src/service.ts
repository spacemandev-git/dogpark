/**
 * `connectServiceIndex`: the API's connection to SpacetimeDB, as the database owner.
 *
 * The owner may subscribe to private tables (SpacetimeDB lets a database's owner read every
 * table; the tests prove it), so this connection subscribes to the small tables behind the
 * synchronous reads and answers them from the SDK's row cache, using the cache's own index
 * lookups. The three big tables are read with short point-query subscriptions. Notifications and
 * chat messages reach `onNotification`/`onChatMessage` through two event tables the module
 * writes alongside them, so the API never holds those tables in memory.
 *
 * Bun/Node only by convention (exported as `@dogpark/stdb/service`), though nothing here needs
 * more than a global WebSocket and fetch.
 */

import type {
  ChannelInput,
  ChannelMessageInput,
  EventInput,
  GroupInput,
  GroupInviteInput,
  JoinRequestInput,
  MembershipInput,
  NotificationInput,
  PostInput,
  RoleInput,
  RsvpInput,
  ServiceIndex,
  ServiceIndexOptions,
} from './service-index.ts';
import type {
  AppSessionRow,
  ChannelMessageRow,
  ChatMessageRow,
  CommentRow,
  KvSecretRow,
  MediaRow,
  NotificationRow,
  PostRow,
  PushDeviceRow,
  UserPrivateRow,
  UserRow,
} from './rows.ts';
import { notifySettingId } from '@dogpark/shared';
import { setGlobalLogLevel } from 'spacetimedb';
import { DbConnection } from './generated/index.ts';
import { postsByAuthorSql, rowByKeySql, rowsOfContainerSql } from './sql.ts';

const BACKOFF_MIN_MS = 500;
const BACKOFF_MAX_MS = 15_000;

/** Tables the API reads synchronously. */
const CACHED_TABLES = [
  'user',
  'user_private',
  'app_session',
  'revocation',
  'kv_secret',
  'push_device',
  'notify_setting',
  'group',
  'role',
  'membership',
  'group_invite',
  'join_request',
  'channel',
  'event',
  'rsvp',
  'ticket',
  'media',
  'chat_member',
] as const;

/** Event tables: inserts are broadcast, never stored. */
const EVENT_TABLES = ['notification_event', 'chat_message_event'] as const;

const key = (...parts: string[]) => parts.join('#');

function errorOf(error: unknown): Error {
  return error instanceof Error ? new Error(error.message) : new Error(String(error));
}

export async function connectServiceIndex(options: ServiceIndexOptions): Promise<ServiceIndex> {
  // The SDK logs every connect attempt at info; keep its own warnings and errors only.
  setGlobalLogLevel('warn');
  /** The connection writes go to. */
  let conn: DbConnection | undefined;
  /** The newest connection whose subscription has applied; reads come from its cache. */
  let readConn: DbConnection | undefined;
  let connected = false;
  let closed = false;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let isReady = false;
  let resolveReady!: () => void;
  const readyPromise = new Promise<void>((resolve) => (resolveReady = resolve));
  const notificationListeners = new Set<(row: NotificationRow) => void>();
  const chatListeners = new Set<(row: ChatMessageRow) => void>();

  const report = (error: unknown) => options.onError?.(error);

  const db = () => {
    if (!readConn) throw new Error('The index is not loaded yet.');
    return readConn.db;
  };

  const scheduleReconnect = () => {
    if (closed || retryTimer) return;
    const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** attempt);
    attempt++;
    retryTimer = setTimeout(
      () => {
        retryTimer = undefined;
        void open();
      },
      delay / 2 + Math.random() * (delay / 2),
    );
  };

  const open = async () => {
    if (closed) return;
    let token: string;
    try {
      token = await options.token();
    } catch (error) {
      report(error);
      scheduleReconnect();
      return;
    }
    if (closed) return;
    const lost = (c: DbConnection, error?: unknown) => {
      if (c !== conn) return;
      connected = false;
      conn = undefined;
      if (error) report(error);
      scheduleReconnect();
    };
    const next = DbConnection.builder()
      .withUri(options.uri)
      .withDatabaseName(options.database)
      .withToken(token)
      .onConnect((c) => {
        if (c !== conn || closed) return;
        connected = true;
        attempt = 0;
        c.db.notificationEvent.onInsert((_ctx, row) => {
          if (!isReady) return;
          for (const l of notificationListeners) l(row as NotificationRow);
        });
        c.db.chatMessageEvent.onInsert((_ctx, row) => {
          if (!isReady) return;
          for (const l of chatListeners) l(row as ChatMessageRow);
        });
        c.subscriptionBuilder()
          .onApplied(() => {
            if (c !== conn) return;
            const previous = readConn;
            readConn = c;
            if (previous && previous !== c) {
              try {
                previous.disconnect();
              } catch {
                // Already closed.
              }
            }
            if (!isReady) {
              isReady = true;
              resolveReady();
            }
          })
          .onError((ctx) => {
            report(ctx.event ?? new Error('The index subscription failed.'));
            c.disconnect();
          })
          .subscribe([...CACHED_TABLES, ...EVENT_TABLES].map((t) => `SELECT * FROM ${t}`));
      })
      .onConnectError((c, error) => lost(c as DbConnection, error))
      .onDisconnect((c, error) => lost(c as DbConnection, error))
      .build();
    conn = next;
  };

  /** Writes sent and not yet resolved, and the `whenSettled` steps waiting for there to be none. */
  let writesInFlight = 0;
  const settledWaiters: (() => void)[] = [];

  /** Runs a reducer on the write connection. Resolves when committed; the cache already reflects it. */
  const write = async (reducer: string, args: unknown): Promise<void> => {
    const c = conn;
    if (!c || !connected) throw new Error('The index is not connected.');
    const fn = (c.reducers as unknown as Record<string, (a: unknown) => Promise<void>>)[reducer];
    if (!fn) throw new Error(`Unknown reducer ${reducer}.`);
    // Counted before the call is sent, and the SDK rejects a call its connection lost, so the
    // count always comes back down.
    writesInFlight++;
    try {
      await fn.call(c.reducers, args);
    } catch (error) {
      throw errorOf(error);
    } finally {
      writesInFlight--;
      // Each waiter looks again for itself: the one before it may have sent a write.
      if (writesInFlight === 0) for (const waiter of settledWaiters.splice(0)) waiter();
    }
  };

  const whenSettled = <T>(step: () => T | Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const attempt = () => {
        if (writesInFlight > 0) {
          settledWaiters.push(attempt);
          return;
        }
        try {
          resolve(step());
        } catch (error) {
          reject(error);
        }
      };
      attempt();
    });

  /** A one-row lookup on a table this connection does not cache. */
  const pointQuery = <R>(table: 'post' | 'comment' | 'channel_message', uri: string): Promise<R | undefined> => {
    const c = conn;
    if (!c || !connected) return Promise.reject(new Error('The index is not connected.'));
    const cacheOf = () =>
      ({ post: c.db.post, comment: c.db.comment, channel_message: c.db.channelMessage })[table] as unknown as {
        uri: { find(uri: string): R | null };
      };
    return new Promise<R | undefined>((resolve, reject) => {
      const handle = c
        .subscriptionBuilder()
        .onApplied(() => {
          // Copy before unsubscribing, which removes the row from the cache.
          const row = cacheOf().uri.find(uri);
          resolve(row ? { ...row } : undefined);
          try {
            handle.unsubscribe();
          } catch {
            // The connection went away; the subscription went with it.
          }
        })
        .onError((ctx) => reject(errorOf(ctx.event ?? new Error('Lookup failed.'))))
        .subscribe(rowByKeySql(table, uri));
    });
  };

  /** Every row whose `column` is `value`, on a table this connection does not cache. `sql` selects exactly those rows. */
  const rowsWhere = <R>(table: 'post' | 'comment' | 'channel_message', column: string, value: string, sql: string): Promise<R[]> => {
    const c = conn;
    if (!c || !connected) return Promise.reject(new Error('The index is not connected.'));
    const cacheOf = () =>
      ({ post: c.db.post, comment: c.db.comment, channel_message: c.db.channelMessage })[table] as unknown as {
        iter(): Iterable<Record<string, unknown>>;
      };
    return new Promise<R[]>((resolve, reject) => {
      const handle = c
        .subscriptionBuilder()
        .onApplied(() => {
          // The cache is shared with any lookup running at the same moment, so keep only our rows,
          // and copy them before unsubscribing removes them.
          const rows: R[] = [];
          for (const row of cacheOf().iter()) if (row[column] === value) rows.push({ ...row } as R);
          resolve(rows);
          try {
            handle.unsubscribe();
          } catch {
            // The connection went away; the subscription went with it.
          }
        })
        .onError((ctx) => reject(errorOf(ctx.event ?? new Error('Lookup failed.'))))
        .subscribe(sql);
    });
  };

  /** Every row of one group or channel on a table this connection does not cache. */
  const containerQuery = <R>(table: 'post' | 'comment' | 'channel_message', container: string): Promise<R[]> =>
    rowsWhere<R>(table, table === 'channel_message' ? 'channelId' : 'groupDid', container, rowsOfContainerSql(table, container));

  await open();

  const index: ServiceIndex = {
    ready: () => readyPromise,
    isConnected: () => connected,
    whenSettled,
    async close() {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      for (const c of new Set([conn, readConn])) {
        try {
          c?.disconnect();
        } catch {
          // Not connected.
        }
      }
      conn = undefined;
      connected = false;
    },

    // ---- Reads -------------------------------------------------------------------
    getUser: (did) => db().user.did.find(did) ?? undefined,
    getUserByHandle: (handle) => db().user.handle.filter(handle).next().value ?? undefined,
    getUserPrivate: (did) => db().userPrivate.did.find(did) ?? undefined,
    allUsers: () => db().user.iter(),
    getSession: (tokenHash) => db().appSession.tokenHash.find(tokenHash) ?? undefined,
    signedOutAt: (did) => db().revocation.did.find(did)?.notBefore ?? 0,
    getSecret: (k) => db().kvSecret.key.find(k) ?? undefined,
    listPushDevices: (did) => [...db().pushDevice.did.filter(did)],
    getGroup: (did) => db().group.did.find(did) ?? undefined,
    allGroups: () => db().group.iter(),
    getRole: (groupDid, roleId) => db().role.id.find(key(groupDid, roleId)) ?? undefined,
    listRoles: (groupDid) => [...db().role.groupDid.filter(groupDid)],
    getMembership: (groupDid, memberDid) => db().membership.id.find(key(groupDid, memberDid)) ?? undefined,
    listMembers: (groupDid) => [...db().membership.groupDid.filter(groupDid)],
    listMembershipsOf: (memberDid) => [...db().membership.memberDid.filter(memberDid)],
    getInvite: (groupDid, memberDid) => db().groupInvite.id.find(key(groupDid, memberDid)) ?? undefined,
    getJoinRequest: (groupDid, memberDid) => db().joinRequest.id.find(key(groupDid, memberDid)) ?? undefined,
    listJoinRequests: (groupDid) => [...db().joinRequest.groupDid.filter(groupDid)],
    getChannel: (channelId) => db().channel.id.find(channelId) ?? undefined,
    listChannels: (groupDid) => [...db().channel.groupDid.filter(groupDid)],
    getEvent: (uri) => db().event.uri.find(uri) ?? undefined,
    getEventByShareToken: (token) => (token ? (db().event.shareToken.filter(token).next().value ?? undefined) : undefined),
    listEvents: (groupDid) => [...db().event.groupDid.filter(groupDid)],
    getRsvp: (eventUri, attendeeDid) => db().rsvp.id.find(key(eventUri, attendeeDid)) ?? undefined,
    listRsvps: (eventUri) => [...db().rsvp.eventUri.filter(eventUri)],
    getTicket: (eventUri, attendeeDid) => db().ticket.id.find(key(eventUri, attendeeDid)) ?? undefined,
    getMedia: (id) => db().media.id.find(id) ?? undefined,
    listMediaIn: (scopeKind, scopeId) => {
      const rows: MediaRow[] = [];
      for (const row of db().media.iter()) if (row.scopeKind === scopeKind && row.scopeId === scopeId) rows.push({ ...row });
      return rows;
    },
    getChatMember: (chatId, memberDid) => db().chatMember.id.find(key(chatId, memberDid)) ?? undefined,
    listChatMembers: (chatId) => [...db().chatMember.chatId.filter(chatId)],
    getNotifySetting: (did, scope, target) => db().notifySetting.id.find(notifySettingId(did, scope, target)) ?? undefined,
    getPost: (uri) => pointQuery<PostRow>('post', uri),
    getComment: (uri) => pointQuery<CommentRow>('comment', uri),
    getChannelMessage: (uri) => pointQuery<ChannelMessageRow>('channel_message', uri),
    listPosts: (groupDid) => containerQuery<PostRow>('post', groupDid),
    listComments: (groupDid) => containerQuery<CommentRow>('comment', groupDid),
    listChannelMessages: (channelId) => containerQuery<ChannelMessageRow>('channel_message', channelId),
    listPostsBy: (authorDid) => rowsWhere<PostRow>('post', 'authorDid', authorDid, postsByAuthorSql(authorDid)),

    // ---- Writes ------------------------------------------------------------------
    putUser: (row: UserRow) => write('putUser', { row }),
    putUserPrivate: (row: UserPrivateRow) => write('putUserPrivate', { row }),
    putSession: (row: AppSessionRow) => write('putSession', { row }),
    deleteSession: (tokenHash) => write('deleteSession', { tokenHash }),
    deleteSessionsOf: (did) => write('deleteSessionsOf', { did }),
    revokeIdentity: (did, notBefore) => write('revokeIdentity', { did, notBefore }),
    putSecret: (row: KvSecretRow) => write('putSecret', { row }),
    deleteSecret: (k) => write('deleteSecret', { key: k }),
    putPushDevice: (row: PushDeviceRow) => write('putPushDevice', { row }),
    deletePushDevice: (id) => write('deletePushDevice', { id }),
    putGroup: (row: GroupInput) => write('putGroup', { row: { ...row, memberCount: 0, postSeq: 0 } }),
    deleteGroup: (did) => write('deleteGroup', { did }),
    putRole: (row: RoleInput) => write('putRole', { row: { ...row, id: '' } }),
    deleteRole: (groupDid, roleId) => write('deleteRole', { groupDid, roleId }),
    putMembership: (row: MembershipInput) => write('putMembership', { row: { ...row, id: '' } }),
    deleteMembership: (groupDid, memberDid) => write('deleteMembership', { groupDid, memberDid }),
    putInvite: (row: GroupInviteInput) => write('putInvite', { row: { ...row, id: '' } }),
    deleteInvite: (groupDid, memberDid) => write('deleteInvite', { groupDid, memberDid }),
    putJoinRequest: (row: JoinRequestInput) => write('putJoinRequest', { row: { ...row, id: '' } }),
    deleteJoinRequest: (groupDid, memberDid) => write('deleteJoinRequest', { groupDid, memberDid }),
    putPost: (row: PostInput) => write('putPost', { row: { ...row, seq: 0, commentCount: 0, pollTally: '' } }),
    setPollVote: (postUri, voterDid, option, at) => write('setPollVote', { postUri, voterDid, option: option ?? -1, at }),
    deletePost: (uri) => write('deletePost', { uri }),
    putComment: (row: CommentRow) => write('putComment', { row }),
    deleteComment: (uri) => write('deleteComment', { uri }),
    setHidden: (uri, hidden) => write('setHidden', { uri, hidden }),
    putChannel: (row: ChannelInput) => write('putChannel', { row: { ...row, messageSeq: 0, lastMessageAt: 0 } }),
    deleteChannel: (channelId) => write('deleteChannel', { channelId }),
    putChannelMessage: (row: ChannelMessageInput) => write('putChannelMessage', { row: { ...row, seq: 0 } }),
    deleteChannelMessage: (uri) => write('deleteChannelMessage', { uri }),
    putEvent: (row: EventInput) => write('putEvent', { row: { ...row, goingCount: 0 } }),
    deleteEvent: (uri) => write('deleteEvent', { uri }),
    setRsvp: (input: RsvpInput) => write('setRsvp', input),
    deleteRsvp: (eventUri, attendeeDid) => write('deleteRsvp', { eventUri, attendeeDid }),
    checkIn: (eventUri, attendeeDid, byDid, at) => write('checkIn', { eventUri, attendeeDid, byDid, at }),
    undoCheckIn: (eventUri, attendeeDid) => write('undoCheckIn', { eventUri, attendeeDid }),
    putMedia: (row: MediaRow) => write('putMedia', { row }),
    deleteMedia: (id) => write('deleteMedia', { id }),
    setNotifySetting: (did, scope, target, settings, at) => write('setNotifySetting', { did, scope, target, settings, updatedAt: at }),
    notify: (items: NotificationInput[]) =>
      items.length === 0 ? Promise.resolve() : write('notify', { items: items.map((i) => ({ ...i, postUri: i.postUri ?? '', id: 0n, readAt: 0 })) }),

    // ---- Events ------------------------------------------------------------------
    onNotification(listener) {
      notificationListeners.add(listener);
      return () => notificationListeners.delete(listener);
    },
    onChatMessage(listener) {
      chatListeners.add(listener);
      return () => chatListeners.delete(listener);
    },
  };
  return index;
}
