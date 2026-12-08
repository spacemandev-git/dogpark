/**
 * The tables of the Dog Park index. Column names, order and types follow
 * `packages/stdb/src/rows.ts` exactly; that file is the contract and this one implements it.
 *
 * SpacetimeDB can never rename, retype, reorder or remove a column once it holds data. New
 * columns go at the end of a table with a `.default(...)`.
 *
 * Every table is private except `user`. Clients read through the views in `views.ts`; the API
 * (the database owner) subscribes to private tables directly.
 */

import { CaseConversionPolicy, schema, table, t } from 'spacetimedb/server';

/** Singleton (id 0): who owns the database and which tokens it accepts. */
const config = table(
  { name: 'config' },
  {
    id: t.u32().primaryKey(),
    owner: t.identity(),
    issuer: t.string(),
    audience: t.string(),
  },
);

const user = table(
  { name: 'user', public: true },
  {
    did: t.string().primaryKey(),
    handle: t.string().index('btree'),
    displayName: t.string(),
    avatarUrl: t.string(),
    bio: t.string(),
    e2eePublicKey: t.string(),
    createdAt: t.f64(),
    updatedAt: t.f64(),
  },
);

const userPrivate = table(
  { name: 'user_private' },
  {
    did: t.string().primaryKey(),
    zip: t.string(),
    zipUpdatedAt: t.f64(),
    onboarded: t.bool(),
    keyBackup: t.string(),
    location: t.string().default(''),
  },
);

const identityMap = table(
  { name: 'identity_map' },
  {
    identity: t.identity().primaryKey(),
    did: t.string().index('btree'),
  },
);

/**
 * When a person last signed out everywhere. Their tokens name it in their subject (`stdbSubject`
 * in packages/shared), so each sign-out gives them a new identity, and their `identity_map` rows
 * go at the same moment, which is what cuts off the connections that were open. A row is never
 * removed: without it the person's tokens would go back to their first identity, and a
 * connection left open under that one would be them again.
 */
const revocation = table(
  { name: 'revocation' },
  {
    did: t.string().primaryKey(),
    notBefore: t.f64(),
  },
);

const appSession = table(
  { name: 'app_session' },
  {
    tokenHash: t.string().primaryKey(),
    did: t.string().index('btree'),
    client: t.string(),
    createdAt: t.f64(),
    expiresAt: t.f64(),
  },
);

const kvSecret = table(
  { name: 'kv_secret' },
  {
    key: t.string().primaryKey(),
    value: t.string(),
    expiresAt: t.f64(),
  },
);

const pushDevice = table(
  { name: 'push_device' },
  {
    id: t.string().primaryKey(),
    did: t.string().index('btree'),
    platform: t.string(),
    token: t.string(),
    createdAt: t.f64(),
    lastSeenAt: t.f64(),
  },
);

const group = table(
  { name: 'group' },
  {
    did: t.string().primaryKey(),
    handle: t.string(),
    name: t.string(),
    description: t.string(),
    avatarUrl: t.string(),
    bannerUrl: t.string(),
    visibility: t.string(),
    joinPolicy: t.string(),
    listed: t.bool(),
    zipMode: t.string(),
    zipList: t.string(),
    memberCount: t.u32(),
    postSeq: t.u32(),
    createdAt: t.f64(),
    updatedAt: t.f64(),
    area: t.string().default(''),
  },
);

const role = table(
  { name: 'role' },
  {
    id: t.string().primaryKey(),
    groupDid: t.string().index('btree'),
    roleId: t.string(),
    name: t.string(),
    description: t.string(),
    color: t.string(),
    emoji: t.string(),
    powers: t.string(),
    permissions: t.string(),
    canAssign: t.string(),
    isDefault: t.bool(),
    isBot: t.bool(),
    position: t.u32(),
  },
);

const membership = table(
  { name: 'membership' },
  {
    id: t.string().primaryKey(),
    groupDid: t.string().index('btree'),
    memberDid: t.string().index('btree'),
    roles: t.string(),
    joinedAt: t.f64(),
    confirmed: t.bool(),
  },
);

const groupInvite = table(
  { name: 'group_invite' },
  {
    id: t.string().primaryKey(),
    groupDid: t.string().index('btree'),
    memberDid: t.string().index('btree'),
    invitedBy: t.string(),
    message: t.string(),
    createdAt: t.f64(),
    expiresAt: t.f64(),
  },
);

const joinRequest = table(
  { name: 'join_request' },
  {
    id: t.string().primaryKey(),
    groupDid: t.string().index('btree'),
    memberDid: t.string().index('btree'),
    message: t.string(),
    createdAt: t.f64(),
  },
);

const post = table(
  {
    name: 'post',
    indexes: [{ accessor: 'byGroupSeq', algorithm: 'btree', columns: ['groupDid', 'seq'] }],
  },
  {
    uri: t.string().primaryKey(),
    groupDid: t.string(),
    seq: t.u32(),
    // Indexed for a person's profile, which lists their posts across groups.
    authorDid: t.string().index('btree'),
    text: t.string(),
    facets: t.string(),
    media: t.string(),
    embed: t.string(),
    createdAt: t.f64(),
    editedAt: t.f64(),
    commentCount: t.u32(),
    hidden: t.bool(),
    poll: t.string().default(''),
    pollTally: t.string().default(''),
  },
);

/**
 * One person's vote in a post's poll. App-private: no atproto record holds it, so this table is
 * never dropped. No view hands out anyone's row but the voter's own.
 */
const pollVote = table(
  { name: 'poll_vote' },
  {
    id: t.string().primaryKey(),
    postUri: t.string().index('btree'),
    groupDid: t.string().index('btree'),
    voterDid: t.string().index('btree'),
    option: t.u32(),
    votedAt: t.f64(),
  },
);

const comment = table(
  { name: 'comment' },
  {
    uri: t.string().primaryKey(),
    postUri: t.string().index('btree'),
    parentUri: t.string().index('btree'),
    groupDid: t.string().index('btree'),
    authorDid: t.string(),
    text: t.string(),
    facets: t.string(),
    media: t.string(),
    embed: t.string(),
    depth: t.u32(),
    createdAt: t.f64(),
    editedAt: t.f64(),
    hidden: t.bool(),
  },
);

const channel = table(
  { name: 'channel' },
  {
    id: t.string().primaryKey(),
    groupDid: t.string().index('btree'),
    name: t.string(),
    description: t.string(),
    readRoles: t.string(),
    messageSeq: t.u32(),
    lastMessageAt: t.f64(),
    createdAt: t.f64(),
  },
);

const channelMessage = table(
  {
    name: 'channel_message',
    indexes: [{ accessor: 'byChannelSeq', algorithm: 'btree', columns: ['channelId', 'seq'] }],
  },
  {
    uri: t.string().primaryKey(),
    channelId: t.string(),
    seq: t.u32(),
    groupDid: t.string().index('btree'),
    authorDid: t.string(),
    text: t.string(),
    facets: t.string(),
    media: t.string(),
    embed: t.string(),
    replyTo: t.string(),
    createdAt: t.f64(),
    editedAt: t.f64(),
    hidden: t.bool(),
  },
);

const channelRead = table(
  { name: 'channel_read' },
  {
    id: t.string().primaryKey(),
    memberDid: t.string().index('btree'),
    channelId: t.string().index('btree'),
    lastReadSeq: t.u32(),
  },
);

const event = table(
  { name: 'event' },
  {
    uri: t.string().primaryKey(),
    groupDid: t.string().index('btree'),
    name: t.string(),
    description: t.string(),
    bannerUrl: t.string(),
    startsAt: t.f64(),
    endsAt: t.f64(),
    timezone: t.string(),
    location: t.string(),
    showAttendees: t.bool(),
    shareable: t.bool(),
    requiresApproval: t.bool(),
    capacity: t.u32(),
    hosts: t.string(),
    // Unique among non-empty values; enforced by `put_event`, since an index-level unique
    // constraint would also forbid two events without a share link.
    shareToken: t.string().index('btree'),
    createdBy: t.string(),
    goingCount: t.u32(),
    createdAt: t.f64(),
    updatedAt: t.f64(),
    cancelled: t.bool(),
  },
);

const rsvp = table(
  { name: 'rsvp' },
  {
    id: t.string().primaryKey(),
    eventUri: t.string().index('btree'),
    attendeeDid: t.string().index('btree'),
    status: t.string(),
    isGuest: t.bool(),
    updatedAt: t.f64(),
    checkedInAt: t.f64(),
    checkedInBy: t.string(),
  },
);

const ticket = table(
  { name: 'ticket' },
  {
    id: t.string().primaryKey(),
    eventUri: t.string().index('btree'),
    attendeeDid: t.string().index('btree'),
    code: t.string(),
    issuedAt: t.f64(),
  },
);

const media = table(
  { name: 'media' },
  {
    id: t.string().primaryKey(),
    ownerDid: t.string(),
    scopeKind: t.string(),
    scopeId: t.string(),
    kind: t.string(),
    mime: t.string(),
    size: t.f64(),
    width: t.u32(),
    height: t.u32(),
    durationMs: t.f64(),
    name: t.string(),
    status: t.string(),
    error: t.string(),
    encrypted: t.bool(),
    storageKey: t.string(),
    thumbKey: t.string(),
    sha256: t.string(),
    compressed: t.bool(),
    createdAt: t.f64(),
    alt: t.string().default(''),
  },
);

const notificationColumns = {
  recipientDid: t.string(),
  kind: t.string(),
  actorDid: t.string(),
  groupDid: t.string(),
  subjectUri: t.string(),
  preview: t.string(),
  createdAt: t.f64(),
  readAt: t.f64(),
  // The post a comment belongs to, for notifications about comments; empty for the rest.
  postUri: t.string().default(''),
};

const notification = table(
  { name: 'notification' },
  {
    id: t.u64().primaryKey().autoInc(),
    ...notificationColumns,
    recipientDid: t.string().index('btree'),
  },
);

/**
 * A person's notification settings for one group, chat or event, as JSON (`notifySettingsJson`
 * in packages/shared). App-private: no atproto record holds them, so this table is never dropped.
 * No row means the defaults; the API deletes a row set back to them.
 */
const notifySetting = table(
  { name: 'notify_setting' },
  {
    id: t.string().primaryKey(),
    did: t.string().index('btree'),
    scope: t.string(),
    target: t.string(),
    settings: t.string(),
    updatedAt: t.f64(),
  },
);

const chat = table(
  { name: 'chat' },
  {
    id: t.string().primaryKey(),
    kind: t.string(),
    title: t.string(),
    createdBy: t.string(),
    createdAt: t.f64(),
    keyEpoch: t.u32(),
    messageSeq: t.u32(),
    lastMessageAt: t.f64(),
    keyedEpoch: t.u32().default(0),
  },
);

const dmIndex = table(
  { name: 'dm_index' },
  {
    pairKey: t.string().primaryKey(),
    chatId: t.string(),
  },
);

const chatMember = table(
  { name: 'chat_member' },
  {
    id: t.string().primaryKey(),
    chatId: t.string().index('btree'),
    memberDid: t.string().index('btree'),
    role: t.string(),
    addedBy: t.string(),
    joinedAt: t.f64(),
    joinedSeq: t.u32(),
    lastReadSeq: t.u32(),
    muted: t.bool(),
  },
);

const chatKey = table(
  { name: 'chat_key' },
  {
    id: t.string().primaryKey(),
    chatId: t.string().index('btree'),
    recipientDid: t.string().index('btree'),
    epoch: t.u32(),
    wrappedKey: t.string(),
    wrappedBy: t.string(),
  },
);

const chatMessageColumns = {
  id: t.string(),
  chatId: t.string(),
  seq: t.u32(),
  senderDid: t.string(),
  epoch: t.u32(),
  nonce: t.string(),
  ciphertext: t.string(),
  createdAt: t.f64(),
  deleted: t.bool(),
};

const chatMessage = table(
  {
    name: 'chat_message',
    indexes: [{ accessor: 'byChatSeq', algorithm: 'btree', columns: ['chatId', 'seq'] }],
  },
  { ...chatMessageColumns, id: t.string().primaryKey() },
);

/**
 * De-duplicates retried sends: `<chatId>#<senderDid>#<clientId>` → the message's seq. Never
 * exposed. A retry comes within moments of the send it repeats, so rows are swept after a day.
 */
const chatSend = table(
  { name: 'chat_send' },
  {
    id: t.string().primaryKey(),
    seq: t.u32(),
    at: t.f64().default(0),
  },
);

/** How many chats one person started, and how many people they named, in the hour from `windowStart`. */
const chatQuota = table(
  { name: 'chat_quota' },
  {
    did: t.string().primaryKey(),
    windowStart: t.f64(),
    chats: t.u32(),
    people: t.u32(),
  },
);

/**
 * Event tables: rows are broadcast to subscribers when inserted and never stored. The API
 * subscribes to them to send push notifications without holding every notification and chat
 * message in memory.
 */
const notificationEvent = table(
  { name: 'notification_event', event: true },
  { id: t.u64(), ...notificationColumns },
);

const chatMessageEvent = table({ name: 'chat_message_event', event: true }, chatMessageColumns);

/** Hourly sweep of expired sessions and secrets. */
const sweepTimer = table(
  { name: 'sweep_timer' },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    scheduledAt: t.scheduleAt(),
  },
);

// No case conversion: SQL column names are exactly the camelCase names of rows.ts. The default
// policy snake-cases them and generated bindings camel-case them back, which is lossy
// (`e2eePublicKey` would come back as `e2EePublicKey`).
const spacetimedb = schema(
  {
    config,
    user,
    userPrivate,
    identityMap,
    revocation,
    appSession,
    kvSecret,
    pushDevice,
    group,
    role,
    membership,
    groupInvite,
    joinRequest,
    post,
    comment,
    channel,
    channelMessage,
    channelRead,
    event,
    rsvp,
    ticket,
    media,
    notification,
    chat,
    dmIndex,
    chatMember,
    chatKey,
    chatMessage,
    chatSend,
    chatQuota,
    notificationEvent,
    chatMessageEvent,
    sweepTimer,
    notifySetting,
    pollVote,
  },
  { CASE_CONVERSION_POLICY: CaseConversionPolicy.None },
);

export default spacetimedb;
export { sweepTimer };
export {
  user,
  userPrivate,
  group,
  role,
  membership,
  groupInvite,
  joinRequest,
  post,
  pollVote,
  comment,
  channel,
  channelMessage,
  channelRead,
  event,
  rsvp,
  ticket,
  notification,
  notifySetting,
  chat,
  chatMember,
  chatKey,
  chatMessage,
};
