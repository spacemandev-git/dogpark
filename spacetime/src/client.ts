/**
 * Reducers a signed-in person calls directly: exactly `ClientReducers` in
 * packages/stdb/src/contract.ts. Each acts as the DID bound to the caller's identity and throws a
 * `SenderError` with a readable message when the caller may not do it.
 *
 * Chats are end-to-end encrypted: the module stores ciphertext and sealed keys and never sees
 * plaintext. It enforces who is in a chat, which key epoch is current, and that every membership
 * change moves to exactly the next epoch with a key sealed to exactly the new membership.
 *
 * Whoever makes a membership change supplies the next key, with one exception: someone leaving
 * supplies nothing, because they would be choosing a key for a chat they are no longer in. Their
 * leaving moves the chat to an epoch that has no key (`keyedEpoch` stays behind `keyEpoch`),
 * nothing can be sent in it, and the first remaining member to notice supplies the next key
 * (`rekey_chat`). None of this is what keeps the server honest; clients check every key they are
 * handed (packages/client-core/src/chat/engine.ts).
 */

import { SenderError, t } from 'spacetimedb/server';
import spacetimedb from './schema.ts';
import { DM_ID_PREFIX, dmChatId } from './dm-id.ts';
import {
  LIMITS,
  addNotification,
  canReadChannel,
  id,
  maxLen,
  nowMs,
  requireDid,
  type Ctx,
} from './helpers.ts';

// Sizes of opaque values. A sealed chat key is 226 characters of base64url; an encrypted
// title of `LIMITS.chatTitleMax` characters about 480; a message payload of
// `LIMITS.messageTextMax` characters plus attachment references stays well under 64k.
const WRAPPED_KEY_MAX = 512;
const TITLE_MAX = 1_024;
const NONCE_MAX = 64;
const CIPHERTEXT_MAX = 65_536;
const CLIENT_ID_MAX = 64;
const CHAT_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
// Starting a chat or adding to one puts a row and a notification in front of each person named,
// who did not ask for it. Far more than anyone does by hand, and a ceiling on what a script can.
const QUOTA_WINDOW_MS = 60 * 60 * 1000;
const CHATS_PER_WINDOW = 30;
const PEOPLE_PER_WINDOW = 500;

const WrappedKeyInput = t.object('WrappedKeyInput', { did: t.string(), wrappedKey: t.string() });
type WrappedKey = { did: string; wrappedKey: string };

// ---- Notifications, channel reads --------------------------------------------------------
//
// There is no reducer here for a person's public key or key backup: both go through the API
// (`PUT /api/me/e2ee`), which checks that the key is a key and the backup a backup.

export const mark_notifications_read = spacetimedb.reducer({ upToId: t.u64() }, (ctx, { upToId }) => {
  const me = requireDid(ctx);
  const now = nowMs(ctx);
  for (const n of [...ctx.db.notification.recipientDid.filter(me)]) {
    if (n.id <= upToId && n.readAt === 0) ctx.db.notification.id.update({ ...n, readAt: now });
  }
});

export const mark_channel_read = spacetimedb.reducer({ channelId: t.string(), seq: t.u32() }, (ctx, { channelId, seq }) => {
  const me = requireDid(ctx);
  const ch = ctx.db.channel.id.find(channelId);
  if (!ch || !canReadChannel(ctx.db, ch, me)) throw new SenderError('You cannot read this channel.');
  const upTo = Math.min(seq, ch.messageSeq);
  const rowId = id(channelId, me);
  const existing = ctx.db.channelRead.id.find(rowId);
  if (!existing) ctx.db.channelRead.insert({ id: rowId, memberDid: me, channelId, lastReadSeq: upTo });
  else if (upTo > existing.lastReadSeq) ctx.db.channelRead.id.update({ ...existing, lastReadSeq: upTo });
});

// ---- Chats ------------------------------------------------------------------------

export const create_chat = spacetimedb.reducer(
  { chatId: t.string(), kind: t.string(), title: t.string(), keys: t.array(WrappedKeyInput) },
  (ctx, { chatId, kind, title, keys }) => {
    const me = requireDid(ctx);
    if (!CHAT_ID_RE.test(chatId)) throw new SenderError('Invalid chat ID.');
    if (ctx.db.chat.id.find(chatId)) throw new SenderError('A chat with that ID already exists.');
    if (kind !== 'dm' && kind !== 'group') throw new SenderError('A chat is a dm or a group.');
    if (chatId.startsWith(DM_ID_PREFIX) !== (kind === 'dm')) throw new SenderError('Invalid chat ID.');
    maxLen(title, TITLE_MAX, 'The title');
    const dids = checkKeys(ctx, keys);
    if (!dids.includes(me)) throw new SenderError('Include yourself in the chat.');
    const now = nowMs(ctx);
    spendQuota(ctx, me, now, 1, dids.length - 1);

    if (kind === 'dm') {
      if (dids.length !== 2) throw new SenderError('A direct message has exactly two people.');
      if (title) throw new SenderError('A direct message has no title.');
      // A direct message's ID names its two members, which is how a client knows who the chat is
      // between without taking anyone's word for it.
      if (chatId !== dmChatId(dids[0]!, dids[1]!)) throw new SenderError('Invalid chat ID.');
      // The ID is the pair's, so the pair cannot already have a chat under another.
      ctx.db.dmIndex.insert({ pairKey: [...dids].sort().join('#'), chatId });
    } else if (dids.length < 2) {
      throw new SenderError('A group chat needs at least one other person.');
    }

    ctx.db.chat.insert({ id: chatId, kind, title, createdBy: me, createdAt: now, keyEpoch: 1, messageSeq: 0, lastMessageAt: now, keyedEpoch: 1 });
    for (const did of dids) {
      ctx.db.chatMember.insert({
        id: id(chatId, did),
        chatId,
        memberDid: did,
        role: did === me ? 'owner' : 'member',
        addedBy: me,
        joinedAt: now,
        joinedSeq: 0,
        lastReadSeq: 0,
        muted: false,
      });
    }
    insertKeys(ctx, chatId, 1, keys, me);
    notifyAdded(ctx, chatId, dids.filter((d) => d !== me), me, now);
  },
);

export const send_chat_message = spacetimedb.reducer(
  { chatId: t.string(), epoch: t.u32(), nonce: t.string(), ciphertext: t.string(), clientId: t.string() },
  (ctx, a) => {
    const me = requireDid(ctx);
    const member = ctx.db.chatMember.id.find(id(a.chatId, me));
    const c = ctx.db.chat.id.find(a.chatId);
    if (!member || !c) throw new SenderError('You are not in this chat.');
    if (a.epoch !== c.keyEpoch) throw new SenderError('StaleEpoch: the chat key changed. Try again.');
    if (keyedEpochOf(c) !== c.keyEpoch) throw new SenderError('StaleEpoch: this chat is waiting for a new key. Try again.');
    if (!a.nonce || !a.ciphertext) throw new SenderError('The message is empty.');
    maxLen(a.nonce, NONCE_MAX, 'The nonce');
    maxLen(a.ciphertext, CIPHERTEXT_MAX, 'The message');
    maxLen(a.clientId, CLIENT_ID_MAX, 'The client ID');

    const sendId = a.clientId ? id(a.chatId, me, a.clientId) : '';
    if (sendId && ctx.db.chatSend.id.find(sendId)) return; // A retry of a send that already landed.

    const now = nowMs(ctx);
    const seq = c.messageSeq + 1;
    ctx.db.chat.id.update({ ...c, messageSeq: seq, lastMessageAt: now });
    const row = {
      id: id(a.chatId, seq),
      chatId: a.chatId,
      seq,
      senderDid: me,
      epoch: a.epoch,
      nonce: a.nonce,
      ciphertext: a.ciphertext,
      createdAt: now,
      deleted: false,
    };
    ctx.db.chatMessage.insert(row);
    ctx.db.chatMessageEvent.insert(row);
    ctx.db.chatMember.id.update({ ...member, lastReadSeq: seq });
    if (sendId) ctx.db.chatSend.insert({ id: sendId, seq, at: now });
  },
);

export const delete_chat_message = spacetimedb.reducer({ chatId: t.string(), seq: t.u32() }, (ctx, { chatId, seq }) => {
  const me = requireDid(ctx);
  const msg = ctx.db.chatMessage.id.find(id(chatId, seq));
  if (!msg || msg.senderDid !== me) throw new SenderError('You can delete only your own messages.');
  if (!ctx.db.chatMember.id.find(id(chatId, me))) throw new SenderError('You are not in this chat.');
  ctx.db.chatMessage.id.update({ ...msg, nonce: '', ciphertext: '', deleted: true });
});

export const add_chat_members = spacetimedb.reducer(
  { chatId: t.string(), newEpoch: t.u32(), title: t.string(), keys: t.array(WrappedKeyInput) },
  (ctx, { chatId, newEpoch, title, keys }) => {
    const me = requireDid(ctx);
    const c = requireGroupChat(ctx, chatId);
    requireManager(ctx, chatId, me);
    requireNextEpoch(c.keyEpoch, newEpoch);
    maxLen(title, TITLE_MAX, 'The title');
    const dids = checkKeys(ctx, keys);
    const current = [...ctx.db.chatMember.chatId.filter(chatId)].map((m) => m.memberDid);
    const missing = current.filter((d) => !dids.includes(d));
    if (missing.length > 0) throw new SenderError('Seal the new key to everyone already in the chat.');
    const added = dids.filter((d) => !current.includes(d));
    if (added.length === 0) throw new SenderError('Name at least one person to add.');

    const now = nowMs(ctx);
    spendQuota(ctx, me, now, 0, added.length);
    for (const did of added) {
      ctx.db.chatMember.insert({
        id: id(chatId, did),
        chatId,
        memberDid: did,
        role: 'member',
        addedBy: me,
        joinedAt: now,
        // Older messages were sealed under keys the new member never receives; the views also
        // stop them at this point so they never even see the ciphertext.
        joinedSeq: c.messageSeq,
        lastReadSeq: c.messageSeq,
        muted: false,
      });
    }
    ctx.db.chat.id.update({ ...c, keyEpoch: newEpoch, keyedEpoch: newEpoch, title });
    insertKeys(ctx, chatId, newEpoch, keys, me);
    notifyAdded(ctx, chatId, added, me, now);
  },
);

export const remove_chat_member = spacetimedb.reducer(
  { chatId: t.string(), memberDid: t.string(), newEpoch: t.u32(), title: t.string(), keys: t.array(WrappedKeyInput) },
  (ctx, { chatId, memberDid, newEpoch, title, keys }) => {
    const me = requireDid(ctx);
    const c = requireGroupChat(ctx, chatId);
    // Leaving is `leave_chat`: whoever goes must not be the one who makes the key they leave behind.
    if (memberDid === me) throw new SenderError('To leave a chat, leave it; you cannot remove yourself.');
    requireManager(ctx, chatId, me);
    const target = ctx.db.chatMember.id.find(id(chatId, memberDid));
    if (!target) throw new SenderError('That person is not in this chat.');
    if (target.role === 'owner') throw new SenderError('The owner cannot be removed.');
    requireNextEpoch(c.keyEpoch, newEpoch);
    maxLen(title, TITLE_MAX, 'The title');
    const remaining = [...ctx.db.chatMember.chatId.filter(chatId)].filter((m) => m.memberDid !== memberDid);
    requireExactly(checkKeys(ctx, keys), remaining.map((m) => m.memberDid), 'Seal the new key to exactly the people who remain.');

    dropMember(ctx, chatId, memberDid);
    ctx.db.chat.id.update({ ...c, keyEpoch: newEpoch, keyedEpoch: newEpoch, title });
    insertKeys(ctx, chatId, newEpoch, keys, me);
  },
);

/**
 * Leaves a group chat. The chat's key was theirs to read, so it has to change, and it is not for
 * them to choose: the chat moves to an epoch with no key, and a member who remains supplies the
 * next. The epoch moves even if it had no key already, so that a change someone else worked out
 * a moment earlier, with the leaver still in it, is refused like any other stale one.
 */
export const leave_chat = spacetimedb.reducer({ chatId: t.string() }, (ctx, { chatId }) => {
  const me = requireDid(ctx);
  const c = requireGroupChat(ctx, chatId);
  const mine = ctx.db.chatMember.id.find(id(chatId, me));
  if (!mine) throw new SenderError('You are not in this chat.');
  dropMember(ctx, chatId, me);

  const remaining = [...ctx.db.chatMember.chatId.filter(chatId)];
  if (remaining.length === 0) {
    deleteChat(ctx, chatId);
    return;
  }
  if (mine.role === 'owner') {
    // The owner left: hand the chat to the longest-standing admin, else the longest-standing member.
    const byAge = [...remaining].sort((x, y) => x.joinedAt - y.joinedAt);
    const heir = byAge.find((m) => m.role === 'admin') ?? byAge[0]!;
    ctx.db.chatMember.id.update({ ...heir, role: 'owner' });
  }
  ctx.db.chat.id.update({ ...c, keyEpoch: c.keyEpoch + 1, keyedEpoch: keyedEpochOf(c) });
});

/**
 * Gives a chat a new key for the people already in it, with nobody added or removed. Any member
 * may: it is how a chat someone left gets its key back, and how a chat is re-sealed for a member
 * who replaced their own key. Direct messages too.
 */
export const rekey_chat = spacetimedb.reducer(
  { chatId: t.string(), newEpoch: t.u32(), title: t.string(), keys: t.array(WrappedKeyInput) },
  (ctx, { chatId, newEpoch, title, keys }) => {
    const me = requireDid(ctx);
    const c = ctx.db.chat.id.find(chatId);
    if (!c || !ctx.db.chatMember.id.find(id(chatId, me))) throw new SenderError('You are not in this chat.');
    requireNextEpoch(c.keyEpoch, newEpoch);
    maxLen(title, TITLE_MAX, 'The title');
    if (c.kind !== 'group' && title) throw new SenderError('A direct message has no title.');
    const members = [...ctx.db.chatMember.chatId.filter(chatId)].map((m) => m.memberDid);
    requireExactly(checkKeys(ctx, keys), members, 'Seal the new key to exactly the people in the chat.');
    ctx.db.chat.id.update({ ...c, keyEpoch: newEpoch, keyedEpoch: newEpoch, title });
    insertKeys(ctx, chatId, newEpoch, keys, me);
  },
);

export const rename_chat = spacetimedb.reducer({ chatId: t.string(), title: t.string() }, (ctx, { chatId, title }) => {
  const me = requireDid(ctx);
  const c = requireGroupChat(ctx, chatId);
  requireManager(ctx, chatId, me);
  maxLen(title, TITLE_MAX, 'The title');
  ctx.db.chat.id.update({ ...c, title });
});

/**
 * The owner makes someone an admin or a member, or hands over ownership by naming them `owner`
 * (the previous owner becomes an admin).
 */
export const set_chat_member_role = spacetimedb.reducer(
  { chatId: t.string(), memberDid: t.string(), role: t.string() },
  (ctx, { chatId, memberDid, role }) => {
    const me = requireDid(ctx);
    requireGroupChat(ctx, chatId);
    const mine = ctx.db.chatMember.id.find(id(chatId, me));
    if (!mine || mine.role !== 'owner') throw new SenderError('Only the owner can change roles.');
    if (role !== 'owner' && role !== 'admin' && role !== 'member') throw new SenderError('Unknown chat role.');
    const target = ctx.db.chatMember.id.find(id(chatId, memberDid));
    if (!target) throw new SenderError('That person is not in this chat.');
    if (memberDid === me) {
      if (role !== 'owner') throw new SenderError('Hand ownership to someone else first.');
      return;
    }
    ctx.db.chatMember.id.update({ ...target, role });
    if (role === 'owner') ctx.db.chatMember.id.update({ ...mine, role: 'admin' });
  },
);

export const mark_chat_read = spacetimedb.reducer({ chatId: t.string(), seq: t.u32() }, (ctx, { chatId, seq }) => {
  const me = requireDid(ctx);
  const m = ctx.db.chatMember.id.find(id(chatId, me));
  const c = ctx.db.chat.id.find(chatId);
  if (!m || !c) throw new SenderError('You are not in this chat.');
  const upTo = Math.min(seq, c.messageSeq);
  if (upTo > m.lastReadSeq) ctx.db.chatMember.id.update({ ...m, lastReadSeq: upTo });
});

export const set_chat_muted = spacetimedb.reducer({ chatId: t.string(), muted: t.bool() }, (ctx, { chatId, muted }) => {
  const me = requireDid(ctx);
  const m = ctx.db.chatMember.id.find(id(chatId, me));
  if (!m) throw new SenderError('You are not in this chat.');
  if (m.muted !== muted) ctx.db.chatMember.id.update({ ...m, muted });
});

// ---- Helpers (not exported) ---------------------------------------------------------------

/** Validates sealed keys and returns their DIDs: distinct, within limits, each a person with a public key. */
function checkKeys(ctx: Ctx, keys: WrappedKey[]): string[] {
  if (keys.length > LIMITS.chatMembersMax) throw new SenderError(`A chat has at most ${LIMITS.chatMembersMax} people.`);
  const dids: string[] = [];
  for (const k of keys) {
    if (dids.includes(k.did)) throw new SenderError('Each person appears once.');
    if (!k.wrappedKey) throw new SenderError('Every person needs a sealed key.');
    maxLen(k.wrappedKey, WRAPPED_KEY_MAX, 'A sealed key');
    const u = ctx.db.user.did.find(k.did);
    if (!u || !u.e2eePublicKey) throw new SenderError('Someone in this chat has not set up encrypted chat yet.');
    dids.push(k.did);
  }
  return dids;
}

function insertKeys(ctx: Ctx, chatId: string, epoch: number, keys: WrappedKey[], by: string): void {
  for (const k of keys) {
    const rowId = id(chatId, epoch, k.did);
    ctx.db.chatKey.insert({ id: rowId, chatId, recipientDid: k.did, epoch, wrappedKey: k.wrappedKey, wrappedBy: by });
  }
}

function requireGroupChat(ctx: Ctx, chatId: string) {
  const c = ctx.db.chat.id.find(chatId);
  if (!c) throw new SenderError('That chat does not exist.');
  if (c.kind !== 'group') throw new SenderError('Only group chats can do this.');
  return c;
}

function requireManager(ctx: Ctx, chatId: string, me: string): void {
  const m = ctx.db.chatMember.id.find(id(chatId, me));
  if (!m || (m.role !== 'owner' && m.role !== 'admin')) throw new SenderError('Only the owner or an admin can do this.');
}

/** The newest epoch that has a key. A chat from before the column existed has one at its epoch. */
function keyedEpochOf(chat: { keyEpoch: number; keyedEpoch: number }): number {
  return chat.keyedEpoch || chat.keyEpoch;
}

/**
 * Every change to a chat's membership or key moves it on by exactly one epoch. Refusing anything
 * else makes concurrent changes fail cleanly instead of forking the key.
 */
function requireNextEpoch(current: number, next: number): void {
  if (next !== current + 1) throw new SenderError('StaleEpoch: someone else changed this chat first. Try again.');
}

function requireExactly(dids: string[], members: string[], message: string): void {
  if (dids.length !== members.length || !members.every((d) => dids.includes(d))) throw new SenderError(message);
}

/**
 * Takes someone out of a chat entirely: their membership and every key sealed to them, so the
 * views stop serving them both messages and keys.
 */
function dropMember(ctx: Ctx, chatId: string, did: string): void {
  ctx.db.chatMember.id.delete(id(chatId, did));
  for (const k of [...ctx.db.chatKey.recipientDid.filter(did)]) {
    if (k.chatId === chatId) ctx.db.chatKey.id.delete(k.id);
  }
}

/** Counts `chats` started and `people` named against the caller's hour, and refuses past the limit. */
function spendQuota(ctx: Ctx, me: string, now: number, chats: number, people: number): void {
  const row = ctx.db.chatQuota.did.find(me);
  const fresh = !row || now - row.windowStart >= QUOTA_WINDOW_MS;
  const next = {
    did: me,
    windowStart: fresh ? now : row.windowStart,
    chats: (fresh ? 0 : row.chats) + chats,
    people: (fresh ? 0 : row.people) + people,
  };
  if (next.chats > CHATS_PER_WINDOW || next.people > PEOPLE_PER_WINDOW) {
    throw new SenderError('You have started a lot of chats in the last hour. Try again later.');
  }
  if (row) ctx.db.chatQuota.did.update(next);
  else ctx.db.chatQuota.insert(next);
}

function deleteChat(ctx: Ctx, chatId: string): void {
  ctx.db.chat.id.delete(chatId);
  ctx.db.chatMember.chatId.delete(chatId);
  ctx.db.chatKey.chatId.delete(chatId);
  ctx.db.chatMessage.byChatSeq.delete(chatId);
}

function notifyAdded(ctx: Ctx, chatId: string, dids: string[], actor: string, now: number): void {
  for (const did of dids) {
    addNotification(ctx, { recipientDid: did, kind: 'chatAdded', actorDid: actor, groupDid: '', subjectUri: chatId, preview: '', createdAt: now });
  }
}
