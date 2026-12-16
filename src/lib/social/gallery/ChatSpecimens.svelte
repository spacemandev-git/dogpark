<!-- Gallery specimens for encrypted chats. -->
<script lang="ts">
  import { CHAT_NOTIFY_DEFAULTS } from '@dogpark/shared';
  import { CHATS, CHAT_MEMBERS, CHAT_MESSAGES, FELIX, HANA, MENTIONABLE, NOW, PEOPLE, PRIYA, SAFETY_NUMBERS, SAM } from '../fixtures/index.ts';
  import { VIEWER } from '../fixtures/views.ts';
  import { previewComposer } from './preview.svelte.ts';
  import { composerWithUploads } from './samples.ts';
  import ChatsScreen from '../screens/chats/ChatsScreen.svelte';
  import ChatScreen from '../screens/chats/ChatScreen.svelte';
  import NewChatScreen from '../screens/chats/NewChatScreen.svelte';
  import ChatMembersScreen from '../screens/chats/ChatMembersScreen.svelte';
  import SafetyNumberScreen from '../screens/chats/SafetyNumberScreen.svelte';
  import ChatLockedScreen from '../screens/chats/ChatLockedScreen.svelte';
  import type { ChatMessageView, LoadStatus } from '../types.ts';

  let { id, sample }: { id: string; sample: string } = $props();
  const noop = () => {};
  const st = (s: string): LoadStatus => (s === 'loading' ? 'loading' : s === 'error' ? 'error' : 'ready');
  const groupChat = CHATS[1]!;
  const dm = CHATS[0]!;
  const dmMessages: ChatMessageView[] = [
    { seq: 1, senderDid: VIEWER.user.did, createdAt: NOW - 26 * 3_600_000, deleted: false, payload: { v: 1, text: 'Are you still up for leading on Saturday?' } },
    { seq: 2, senderDid: dm.others[0]!.did, createdAt: NOW - 3 * 3_600_000, deleted: false, payload: { v: 1, text: 'Can you lead the shortcut group on Saturday?' } },
  ];
  const KEY_CHANGED_ERROR = 'Priya Shah has a different encryption key than this device remembers. Compare safety numbers with them and accept the new key first.';
  const UNTRUSTED_ERROR = 'The people shown in this chat are not the people its key was made for. Nothing was sent.';
  const dmChanged = { ...dm, changedKeys: [PRIYA] };
  const groupChanged = { ...groupChat, changedKeys: [SAM, HANA] };
  const groupUnknownKey = { ...groupChat, unknownKey: { epoch: 4, from: HANA } };
  const groupRefused = { ...groupChat, keyProblem: "The key for this chat could not be opened on this device, or is not one it can trust. The chat's owner or an admin can give it a new one by sending a message." };
  const chatsChanged = CHATS.map((c) => (c === dm ? dmChanged : c));
  const directSamples = ['direct', 'new-direct', 'key-changed', 'accepting-key', 'accept-key-error', 'send-refused', 'unreadable'];
  const chat = $derived(
    sample === 'key-changed-group' ? groupChanged : sample === 'unknown-key' ? groupUnknownKey : sample === 'key-refused' ? groupRefused : ['key-changed', 'accepting-key', 'accept-key-error'].includes(sample) ? dmChanged : directSamples.includes(sample) ? dm : groupChat,
  );
  const chatMessages = $derived.by((): ChatMessageView[] => {
    if (sample === 'loading' || sample === 'error' || sample === 'new-direct') return [];
    if (sample === 'send-refused')
      return [...dmMessages, { seq: 1e15, key: 'c1', senderDid: VIEWER.user.did, createdAt: NOW - 60_000, deleted: false, payload: { v: 1, text: 'See you at the gate at 9.' }, pending: true, failed: { clientId: 'c1', error: UNTRUSTED_ERROR.replace(' Nothing was sent.', '') } }];
    if (sample === 'unreadable')
      return [
        { seq: 1, senderDid: dm.others[0]!.did, createdAt: NOW - 30 * 3_600_000, deleted: false, payload: null, unreadableReason: 'noKey' },
        { seq: 2, senderDid: dm.others[0]!.did, createdAt: NOW - 26 * 3_600_000, deleted: false, payload: null, unreadableReason: 'corrupt' },
        { seq: 3, senderDid: dm.others[0]!.did, createdAt: NOW - 5 * 60_000, deleted: false, payload: null, unreadableReason: 'waiting' },
      ];
    if (directSamples.includes(sample)) return dmMessages;
    return CHAT_MESSAGES;
  });
  const safetyNumber = (user: typeof PRIYA, changed = false) => ({ user, digits: SAFETY_NUMBERS[0]!.digits, changed });
</script>

{#if id === 'chats'}
  <ChatsScreen chats={sample === 'populated' ? CHATS : sample === 'key-changed' ? chatsChanged : []} status={st(sample)} keyState={sample === 'locked' ? 'locked' : sample === 'not-set-up' ? 'notSetUp' : 'ready'} now={NOW} onretry={noop} />
{:else if id === 'chat'}
  {#key sample}
    <ChatScreen
      {chat}
      viewer={VIEWER}
      people={PEOPLE}
      messages={chatMessages}
      status={st(sample)}
      lastReadSeq={directSamples.includes(sample) ? 1 : 25}
      hasOlder={sample === 'group' || sample === 'loading-older' || sample === 'uploads'}
      loadingOlder={sample === 'loading-older'}
      composer={sample === 'uploads' ? composerWithUploads() : previewComposer()}
      now={NOW}
      onsend={noop}
      onloadolder={noop}
      ondelete={noop}
      onretry={noop}
      onresend={noop}
      ondiscard={noop}
      acceptingKey={sample === 'accepting-key' ? PRIYA.did : null}
      acceptKeyError={sample === 'accept-key-error' ? "This browser couldn't save that on this device. Try again." : null}
      onacceptkey={noop}
      onusenewkey={noop}
    />
  {/key}
{:else if id === 'new-chat'}
  <NewChatScreen
    results={MENTIONABLE}
    noKey={new Set([FELIX.did])}
    creating={sample === 'creating'}
    error={sample === 'error' ? "The chat wasn't created: one person's key couldn't be read. Try again." : sample === 'key-changed' ? KEY_CHANGED_ERROR : null}
    onsearch={noop}
    oncreate={noop}
  />
{:else if id === 'chat-members'}
  <ChatMembersScreen
    chat={sample === 'direct' ? dm : sample === 'key-changed' ? { ...groupChat, changedKeys: [SAM] } : sample === 'muted-for-good' ? { ...groupChat, muted: true } : groupChat}
    viewer={VIEWER}
    members={sample === 'direct' ? CHAT_MEMBERS.filter((m) => m.user.did === VIEWER.user.did).concat([{ user: dm.others[0]!, member: { ...CHAT_MEMBERS[1]!.member, memberDid: dm.others[0]!.did, role: 'member' } }]) : CHAT_MEMBERS}
    searchResults={MENTIONABLE}
    busy={sample === 'busy'}
    error={sample === 'error' ? "Couldn't add Felix: they haven't set up encrypted chat yet." : sample === 'add-key-changed' ? KEY_CHANGED_ERROR : null}
    safetyHref={() => '#'}
    onrename={noop}
    renameError={sample === 'rename-refused' ? UNTRUSTED_ERROR.replace('Nothing was sent.', 'The name was not changed.') : null}
    onsearch={noop}
    onadd={noop}
    onremove={noop}
    onsetrole={noop}
    onleave={noop}
    notify={{ ...CHAT_NOTIFY_DEFAULTS, ...(sample === 'muted-for-a-while' ? { mutedUntil: NOW + 8 * 3_600_000 } : sample === 'badge-only' ? { push: false, showSender: false } : {}) }}
    now={NOW}
    notifyBusy={sample === 'busy'}
    onmute={() => true}
    onunmute={() => true}
    onnotifychange={() => true}
  />
{:else if id === 'safety'}
  {@const single = sample === 'direct' || sample === 'locked'}
  <SafetyNumberScreen
    chatId={single ? dm.chat.id : groupChat.chat.id}
    title={single ? dm.title : groupChat.title}
    isGroup={!single}
    numbers={sample === 'direct' ? [safetyNumber(PRIYA)] : sample === 'member' ? [safetyNumber(SAM)] : ['changed', 'accepting', 'accept-error'].includes(sample) ? [safetyNumber(SAM, true)] : []}
    status={sample === 'locked' ? 'error' : 'ready'}
    error={sample === 'locked' ? 'Unlock encrypted chats to see the safety number.' : null}
    members={groupChat.others.map((u) => ({ user: u, changed: u.did === SAM.did }))}
    memberHref={() => '#'}
    back={single || sample === 'group' ? undefined : { href: '#', label: 'Back to everyone in this chat' }}
    onaccept={noop}
    accepting={sample === 'accepting'}
    acceptError={sample === 'accept-error' ? "This browser couldn't save that on this device. Try again." : null}
  />
{:else if id === 'chat-locked'}
  <ChatLockedScreen unlocking={sample === 'unlocking'} error={sample === 'wrong-passphrase' ? "That passphrase didn't open your key. Check it and try again." : null} onunlock={noop} />
{/if}
