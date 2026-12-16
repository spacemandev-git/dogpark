// Data for encrypted chats: the list, one chat, its members, safety numbers, accepting a changed
// key, new chats and unlocking. Everything comes from the social client's chat engine, which decrypts on
// this device.
import { goto } from '$app/navigation';
import { page } from '$app/state';
import type { ChatMute, ChatMessageView as CoreMessage, ChatSummary } from '@dogpark/client';
import { LIMITS, planEncryptedUpload, type ChatNotifySettings, type UserSummary } from '@dogpark/shared';
import type { ChatMemberRow, UserRow } from '@dogpark/index';
import { act } from '#lib/social/data/act.ts';
import { chatPreview, userRow } from '#lib/social/data/adapt.ts';
import { social, live } from '#lib/social/data/client.ts';
import { notifySettingsOf, saveNotifySettings } from '#lib/social/data/notify.svelte.ts';
import { clock } from '#lib/social/data/clock.svelte.ts';
import { chatComposer } from '#lib/social/data/composer.svelte.ts';
import { retry } from '#lib/social/data/retry.ts';
import { session } from '#lib/social/data/session.svelte.ts';
import { messageOf } from '#lib/social/errors.ts';
import { afterUnlockPath, chatPath } from '#lib/social/paths.ts';
import type { ChatKeyState, ChatMemberView, ChatMessageView, ComposerSubmit, LoadStatus } from '#lib/social/types.ts';
import { toasts } from '#lib/social/ui/toast.svelte.ts';

const e2eeState = live(social.e2ee.state);
const chats = live(social.chats.chats);

/** Whether this device can read chats. While the key is still being read it counts as ready; pages show loading meanwhile. */
export const e2ee = {
  get keyState(): ChatKeyState {
    const s = e2eeState.current;
    return s.status === 'needsSetup' ? 'notSetUp' : s.status === 'locked' ? 'locked' : 'ready';
  },
  get loading() {
    const s = e2eeState.current.status;
    return s === 'loading' || s === 'signedOut';
  },
  get hasBackup() {
    const s = e2eeState.current;
    return s.status === 'locked' ? s.hasBackup : true;
  },
};

export function chatsData() {
  return {
    get chats() {
      return chats.current.data.map(chatPreview);
    },
    get status(): LoadStatus {
      return e2ee.loading ? 'loading' : chats.current.status;
    },
    get keyState() {
      return e2ee.keyState;
    },
    get now() {
      return clock.now;
    },
    onretry: retry,
  };
}

export type ChatLookup = { state: 'loading' } | { state: 'notFound' } | { state: 'error'; message: string } | { state: 'ready'; chat: ChatSummary };

/** One chat from the list, for its pages. Reactive. */
export function findChat(id: string): ChatLookup {
  const c = chats.current;
  const chat = c.data.find((x) => x.id === id);
  if (chat) return { state: 'ready', chat };
  if (c.status === 'loading' || e2ee.loading) return { state: 'loading' };
  if (c.status === 'error') return { state: 'error', message: c.error ?? 'Chats could not be loaded.' };
  return { state: 'notFound' };
}

// Pending messages have no sequence number yet; they sort after every sent one, in the order written.
const PENDING_SEQ = 1e15;

export function messageView(m: CoreMessage): ChatMessageView {
  const b = m.body;
  return {
    seq: m.seq ?? PENDING_SEQ + m.createdAt,
    key: m.key,
    senderDid: m.sender.did,
    createdAt: m.createdAt,
    deleted: b.kind === 'deleted',
    payload: b.kind === 'message' ? b.payload : null,
    pending: m.delivery !== 'sent',
    unreadableReason: b.kind === 'undecryptable' ? b.reason : b.kind === 'pending' ? 'waiting' : undefined,
    // The list already says "Not sent.", so the engine's closing "Nothing was sent." would repeat it.
    failed: m.delivery === 'failed' && m.clientId ? { clientId: m.clientId, error: (m.error ?? 'Something went wrong.').replace(/\s*Nothing was sent\.$/, '') || 'Something went wrong.' } : null,
    progress: m.progress,
  };
}

/**
 * Accepting someone's changed encryption key, with progress and the reason it failed. The engine
 * re-keys the chats shared with them by itself once the key is accepted.
 */
function keyAcceptor() {
  const state = $state({ accepting: null as string | null, error: null as string | null });
  return {
    get accepting() {
      return state.accepting;
    },
    get error() {
      return state.error;
    },
    async accept(person: { did: string; displayName: string; e2eePublicKey: string } | undefined): Promise<void> {
      if (!person || state.accepting) return;
      if (!person.e2eePublicKey) {
        state.error = `${person.displayName} has no encryption key to accept right now.`;
        return;
      }
      state.accepting = person.did;
      state.error = null;
      try {
        await social.e2ee.acceptKey(person.did, person.e2eePublicKey);
        toasts.show(`Accepted ${person.displayName}'s new key. New messages are encrypted for it.`, 'success');
      } catch (error) {
        state.error = messageOf(error);
      } finally {
        state.accepting = null;
      }
    },
  };
}

/** One open chat. `getChat` reads the live summary; `lastReadAtOpen` keeps the "New" divider where it was when the chat opened. */
export function chatData(id: string, getChat: () => ChatSummary, lastReadAtOpen: number) {
  const thread = social.chats.messages(id);
  const messages = live(thread.messages);
  const composer = chatComposer();
  const acceptor = keyAcceptor();
  const newKey = $state({ using: false, error: null as string | null });

  const views = () => messages.current.data.messages;
  return {
    get chat() {
      return chatPreview(getChat());
    },
    get viewer() {
      return session.viewer!;
    },
    get people() {
      const map = new Map<string, UserRow>();
      for (const m of getChat().members) map.set(m.did, userRow(m.person));
      for (const m of views()) if (!map.has(m.sender.did)) map.set(m.sender.did, userRow(m.sender));
      return map;
    },
    get messages() {
      return views().map(messageView);
    },
    get status(): LoadStatus {
      return messages.current.status;
    },
    lastReadSeq: lastReadAtOpen,
    /** The newest message that has been sent, to move the read marker to. */
    get newestSeq() {
      let n = 0;
      for (const m of views()) if (m.seq !== null && m.seq > n) n = m.seq;
      return n;
    },
    get hasOlder() {
      return messages.current.data.hasMore;
    },
    get loadingOlder() {
      return messages.current.loadingMore;
    },
    get keyState() {
      return e2ee.keyState;
    },
    composer,
    get now() {
      return clock.now;
    },
    onsend(draft: ComposerSubmit): boolean {
      const files = composer.filesFor(draft.mediaIds);
      for (const f of files) {
        const plan = planEncryptedUpload(f.type, f.size);
        if (plan.action === 'reject') {
          toasts.show(`${f.name}: ${plan.reason}`, 'danger', 7000);
          return false;
        }
      }
      if (draft.text.length > LIMITS.messageTextMax) return false;
      const { text, facets } = social.composer.prepare(draft.text, draft.mentions);
      const replyTo = draft.replyTo ? Number(draft.replyTo) : undefined;
      const input = { text, facets, replyTo: replyTo && Number.isInteger(replyTo) && replyTo < PENDING_SEQ ? replyTo : undefined };
      // The message shows at once as "sending"; a failure stays in the list with Try again and Discard.
      const sending = files.length ? social.chats.sendFiles(id, files, input) : social.chats.send(id, input);
      sending.catch(() => {});
      composer.reset();
      return true;
    },
    onloadolder: thread.loadOlder,
    ondelete(seq: number) {
      void act(() => social.chats.deleteMessage(id, seq));
    },
    onretry: retry,
    openAttachment: (ref: Parameters<typeof social.chats.openAttachment>[0], thumb: boolean) => social.chats.openAttachment(ref, thumb),
    onresend(clientId: string) {
      social.chats.retry(clientId).catch(() => {});
    },
    ondiscard(clientId: string) {
      social.chats.discard(clientId);
    },
    markRead(seq: number) {
      social.chats.markRead(id, seq).catch(() => {
        // A read marker that did not move is corrected the next time the chat is open.
      });
    },
    get acceptingKey() {
      return acceptor.accepting;
    },
    get acceptKeyError() {
      return acceptor.error;
    },
    onacceptkey(did: string) {
      void acceptor.accept(getChat().changedKeys.find((p) => p.did === did));
    },
    get usingNewKey() {
      return newKey.using;
    },
    get useNewKeyError() {
      return newKey.error;
    },
    async onusenewkey(epoch: number, from: string) {
      if (newKey.using) return;
      newKey.using = true;
      newKey.error = null;
      try {
        await social.chats.acceptNewKey(id, epoch, from);
      } catch (error) {
        newKey.error = messageOf(error);
      } finally {
        newKey.using = false;
      }
    },
  };
}

/** Where the safety number with one person of a chat is. */
export const safetyHref = (chatId: string, did: string) => `${chatPath(chatId, 'safety')}?with=${encodeURIComponent(did)}`;

function memberRow(chat: ChatSummary, m: ChatSummary['members'][number]): ChatMemberRow {
  // Only my own mute setting and read marker are known to me.
  return { id: `${chat.id}#${m.did}`, chatId: chat.id, memberDid: m.did, role: m.role, addedBy: '', joinedAt: m.joinedAt, joinedSeq: 0, lastReadSeq: m.isMe ? chat.lastReadSeq : 0, muted: m.isMe && chat.muted };
}

export function chatMembersData(id: string, getChat: () => ChatSummary) {
  const state = $state({ results: [] as UserSummary[], busy: false, error: null as string | null, renaming: false, renameError: null as string | null, notifyBusy: false });
  let searchSeq = 0;

  async function notifyWrite(work: () => Promise<void>): Promise<boolean> {
    state.notifyBusy = true;
    const ok = (await act(() => work().then(() => true))) ?? false;
    state.notifyBusy = false;
    return ok;
  }

  async function run(work: () => Promise<void>, after?: () => void) {
    state.busy = true;
    state.error = null;
    try {
      await work();
      after?.();
    } catch (error) {
      state.error = messageOf(error);
    } finally {
      state.busy = false;
    }
  }

  return {
    get chat() {
      return chatPreview(getChat());
    },
    get viewer() {
      return session.viewer!;
    },
    get members(): ChatMemberView[] {
      const chat = getChat();
      return chat.members.map((m) => ({ user: userRow(m.person), member: memberRow(chat, m) }));
    },
    get searchResults() {
      return state.results;
    },
    get busy() {
      return state.busy;
    },
    get error() {
      return state.error;
    },
    onsearch(query: string) {
      const seq = ++searchSeq;
      if (!query.trim()) {
        state.results = [];
        return;
      }
      social.composer.searchMentions(query, undefined, 10).then(
        (users) => {
          if (seq === searchSeq) state.results = users;
        },
        () => {},
      );
    },
    onadd(dids: string[]) {
      void run(() => social.chats.addMembers(id, dids), () => toasts.show('Added. They can read what is sent from now on, not what came before.', 'success'));
    },
    onremove(did: string) {
      void run(() => social.chats.removeMember(id, did), () => toasts.show('Removed. They cannot read anything sent from now on.', 'success'));
    },
    onsetrole(did: string, role: 'admin' | 'member') {
      void run(() => social.chats.setRole(id, did, role));
    },
    onleave() {
      void run(
        () => social.chats.leave(id),
        () => void goto('/chats'),
      );
    },
    get notify() {
      return notifySettingsOf('chat', id);
    },
    get now() {
      return clock.now;
    },
    get notifyBusy() {
      return state.notifyBusy;
    },
    onmute: (mute: ChatMute) => notifyWrite(() => social.notifySettings.muteChat(id, mute)),
    // One settings write for both keys: two in a row would each start from the same old row.
    onunmute: (push: boolean) =>
      notifyWrite(async () => {
        if (getChat().muted) await social.chats.setMuted(id, false);
        await social.notifySettings.set('chat', id, { push, mutedUntil: 0 });
      }),
    onnotifychange: (change: Partial<ChatNotifySettings>) => saveNotifySettings('chat', id, change),
    safetyHref: (did: string) => safetyHref(id, did),
    get renaming() {
      return state.renaming;
    },
    get renameError() {
      return state.renameError;
    },
    async onrename(title: string): Promise<boolean> {
      state.renaming = true;
      state.renameError = null;
      try {
        await social.chats.rename(id, title);
        toasts.show('Chat renamed.', 'success');
        return true;
      } catch (error) {
        state.renameError = messageOf(error);
        return false;
      } finally {
        state.renaming = false;
      }
    },
  };
}

/**
 * Safety numbers. `withDid` names one person (any member of a group chat); without it a direct
 * chat shows the number with the other person and a group chat lists its members to pick from.
 */
export function safetyData(id: string, withDid: string | null, getChat: () => ChatSummary) {
  const number = live(withDid ? social.chats.safetyNumberWith(withDid) : social.chats.safetyNumber(id));
  const acceptor = keyAcceptor();
  return {
    get numbers() {
      const n = number.current.data;
      return n ? [{ user: userRow(n.other), digits: n.digits, changed: n.keyChanged }] : [];
    },
    get status(): LoadStatus {
      return number.current.status;
    },
    get error() {
      return number.current.error;
    },
    get members() {
      const chat = getChat();
      const changed = new Set(chat.changedKeys.map((p) => p.did));
      return chat.members.filter((m) => !m.isMe).map((m) => ({ user: userRow(m.person), changed: changed.has(m.did) }));
    },
    memberHref: (did: string) => safetyHref(id, did),
    /** A group chat's number with one member goes back to the list of members. */
    get back() {
      return withDid && getChat().kind === 'group' ? { href: chatPath(id, 'safety'), label: 'Back to everyone in this chat' } : undefined;
    },
    get accepting() {
      return acceptor.accepting !== null;
    },
    get acceptError() {
      return acceptor.error;
    },
    /** Accepts the other person's new key after comparing numbers again. */
    onaccept() {
      const n = number.current.data;
      if (n) void acceptor.accept(n.other);
    },
  };
}

export function newChatData() {
  const state = $state({ results: [] as UserSummary[], noKey: new Set<string>() as ReadonlySet<string>, creating: false, error: null as string | null });
  let searchSeq = 0;
  return {
    get results() {
      return state.results.filter((u) => u.did !== session.me?.did);
    },
    get noKey() {
      return state.noKey;
    },
    get creating() {
      return state.creating;
    },
    get error() {
      return state.error;
    },
    onsearch(query: string) {
      const seq = ++searchSeq;
      if (!query.trim()) {
        state.results = [];
        return;
      }
      social.composer
        .searchMentions(query, undefined, 10)
        .then(async (users) => {
          // People who have not set up encrypted chat cannot be added: nothing can be sealed to them.
          const rows = await social.people.fetch(users.map((u) => u.did)).catch(() => new Map<string, UserRow>());
          if (seq !== searchSeq) return;
          state.results = users;
          state.noKey = new Set(users.filter((u) => !rows.get(u.did)?.e2eePublicKey).map((u) => u.did));
        })
        .catch(() => {});
    },
    async oncreate(chat: { kind: 'dm' | 'group'; title: string; members: string[] }) {
      state.creating = true;
      state.error = null;
      try {
        const chatId = chat.kind === 'dm' ? await social.chats.openDm(chat.members[0]!) : await social.chats.createGroup(chat.title, chat.members);
        await goto(chatPath(chatId));
      } catch (error) {
        state.error = messageOf(error);
      } finally {
        state.creating = false;
      }
    },
  };
}

export function unlockData() {
  const state = $state({ unlocking: false, progress: null as number | null, error: null as string | null });
  async function run(work: (onProgress: (f: number) => void) => Promise<void>) {
    state.unlocking = true;
    state.error = null;
    state.progress = 0;
    try {
      await work((f) => (state.progress = f));
      toasts.show('Chats unlocked on this device.', 'success');
      // Back to the chat the person was reading when they were asked to unlock, if any.
      await goto(afterUnlockPath(page.url.searchParams.get('from')));
    } catch (error) {
      state.error = messageOf(error);
    } finally {
      state.unlocking = false;
      state.progress = null;
    }
  }
  return {
    get hasBackup() {
      return e2ee.hasBackup;
    },
    get unlocking() {
      return state.unlocking;
    },
    get progress() {
      return state.progress;
    },
    get error() {
      return state.error;
    },
    onunlock: (passphrase: string) => run((p) => social.e2ee.unlock(passphrase, p)),
    onreset: (passphrase: string) => run((p) => social.e2ee.reset(passphrase, p)),
    checkPassphrase: (passphrase: string) => social.e2ee.checkPassphrase(passphrase),
  };
}

/** A getter for a chat's live summary that keeps the last one seen, for pages being torn down after it vanished. */
export function chatGetter(id: string, first: ChatSummary): () => ChatSummary {
  let last = first;
  return () => {
    const found = findChat(id);
    if (found.state === 'ready') last = found.chat;
    return last;
  };
}
