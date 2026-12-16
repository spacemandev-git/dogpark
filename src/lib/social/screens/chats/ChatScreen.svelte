<!-- One encrypted chat: who's in it, the messages, and a composer whose files are encrypted before upload. -->
<script lang="ts">
  import { LIMITS, type EncryptedMediaRef } from '@dogpark/shared';
  import Banner from '../../ui/Banner.svelte';
  import Button from '../../ui/Button.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import IconButton from '../../ui/IconButton.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import Composer from '../../components/Composer.svelte';
  import MessageList from '../../components/MessageList.svelte';
  import { chatItems, type MessageItem } from '../../messages.ts';
  import { chatPath, unlockPath } from '../../paths.ts';
  import type { ChatKeyState, ChatMessageView, ChatPreview, ComposerKit, ComposerSubmit, LoadStatus, People, SendResult, Viewer } from '../../types.ts';
  import { afterSend } from '../../send.ts';
  import EncryptedBadge from './EncryptedBadge.svelte';
  import KeyChangedNotice from './KeyChangedNotice.svelte';
  import UnknownKeyNotice from './UnknownKeyNotice.svelte';

  interface Props {
    chat: ChatPreview;
    viewer: Viewer;
    people: People;
    messages: readonly ChatMessageView[];
    status: LoadStatus;
    lastReadSeq: number;
    hasOlder?: boolean;
    loadingOlder?: boolean;
    composer: ComposerKit;
    now?: number;
    /** Whether this device can read and send here. */
    keyState?: ChatKeyState;
    onsend: (draft: ComposerSubmit) => SendResult;
    onloadolder: () => void;
    ondelete: (seq: number) => void;
    onretry: () => void;
    openAttachment?: (ref: EncryptedMediaRef, thumb: boolean) => Promise<Uint8Array>;
    onresend?: (clientId: string) => void;
    ondiscard?: (clientId: string) => void;
    /** The DID whose new key is being accepted, and why the last accept failed. */
    acceptingKey?: string | null;
    acceptKeyError?: string | null;
    onacceptkey?: (did: string) => void;
    /** Whether the chat's new key from someone unknown is being accepted, and why the last try failed. */
    usingNewKey?: boolean;
    useNewKeyError?: string | null;
    onusenewkey?: (epoch: number, from: string) => void;
  }

  let {
    chat,
    viewer,
    people,
    messages,
    status,
    lastReadSeq,
    hasOlder = false,
    loadingOlder = false,
    composer,
    now,
    keyState = 'ready',
    onsend,
    onloadolder,
    ondelete,
    onretry,
    openAttachment,
    onresend,
    ondiscard,
    acceptingKey = null,
    acceptKeyError = null,
    onacceptkey,
    usingNewKey = false,
    useNewKeyError = null,
    onusenewkey,
  }: Props = $props();
  let draft = $state('');
  let replyTo = $state<MessageItem | null>(null);
  const items = $derived(chatItems(messages));
  const subtitle = $derived(chat.chat.kind === 'dm' ? (chat.others[0] ? `@${chat.others[0].handle}` : '') : `${chat.others.length + 1} people`);
</script>

<div class="chat">
  <header class="head">
    <IconButton icon="chevronLeft" label="Back to chats" href="/chats" variant="secondary" />
    {#if chat.chat.kind === 'dm' && chat.others[0]}
      <Avatar name={chat.others[0].displayName} seed={chat.others[0].did} src={chat.others[0].avatarUrl} size={40} />
    {:else}
      <Avatar name={chat.title} seed={chat.chat.id} size={40} shape="rounded" />
    {/if}
    <div class="titles">
      <h1>{chat.title}</h1>
      <p>{subtitle}</p>
    </div>
    <IconButton icon="shield" label="Safety number" href={chatPath(chat.chat.id, 'safety')} />
    <IconButton icon="groups" label="People in this chat" href={chatPath(chat.chat.id, 'members')} />
  </header>
  <div class="enc"><EncryptedBadge href={chatPath(chat.chat.id, 'safety')} /></div>
  {#if keyState === 'ready' && chat.changedKeys?.length && onacceptkey}
    <KeyChangedNotice chatId={chat.chat.id} people={chat.changedKeys} accepting={acceptingKey} error={acceptKeyError} onaccept={onacceptkey} />
  {/if}
  {#if keyState === 'ready' && chat.unknownKey && onusenewkey}
    {@const { epoch, from } = chat.unknownKey}
    <UnknownKeyNotice chatId={chat.chat.id} {from} accepting={usingNewKey} error={useNewKeyError} onaccept={() => onusenewkey(epoch, from.did)} />
  {:else if keyState === 'ready' && chat.keyProblem}
    <Banner tone="warning" icon="key" title="This device will not send in this chat">{chat.keyProblem}</Banner>
  {/if}
  {#if keyState !== 'ready'}
    <Banner tone="info" icon="key" title={keyState === 'locked' ? 'Unlock your chats on this device' : 'Set up encrypted chat'}>
      {keyState === 'locked' ? 'Enter your recovery passphrase to read and send messages here.' : 'Choose a recovery passphrase to start chatting privately.'}
      {#snippet action()}<Button size="sm" variant="primary" href={keyState === 'locked' ? unlockPath(chatPath(chat.chat.id)) : '/onboarding?step=chat'}>{keyState === 'locked' ? 'Unlock' : 'Set up chat'}</Button>{/snippet}
    </Banner>
  {/if}

  {#if status === 'loading'}
    <div class="sk" aria-busy="true">{#each { length: 5 }, i (i)}<div class="row"><Skeleton circle width="36px" /><Skeleton lines={2} /></div>{/each}</div>
  {:else if status === 'error'}
    <InlineError message="Messages could not be loaded." {onretry} />
  {:else if items.length === 0}
    <div class="empty"><EmptyState icon="lock" title="Say hello" body="Messages here are end-to-end encrypted. Only the people in this chat can read them." /></div>
  {:else}
    <MessageList
      messages={items}
      {people}
      viewerDid={viewer.user.did}
      {lastReadSeq}
      {hasOlder}
      {loadingOlder}
      label="Messages with {chat.title}"
      {now}
      {onloadolder}
      onreply={(item) => (replyTo = item)}
      ondelete={(item) => ondelete(item.seq)}
      {openAttachment}
      {onresend}
      {ondiscard}
    />
  {/if}

  {#if keyState === 'ready'}
  <div class="composer">
    <Composer
      {...composer}
      variant="chat"
      encrypted
      bind:value={draft}
      label="Message {chat.title}"
      placeholder="Message"
      submitLabel="Send"
      maxLength={LIMITS.messageTextMax}
      replyingTo={replyTo ? { name: people.get(replyTo.authorDid)?.displayName ?? 'Someone', excerpt: replyTo.text } : null}
      oncancelreply={() => (replyTo = null)}
      onsubmit={(d) => {
        afterSend(onsend({ ...d, replyTo: replyTo?.ref }), () => {
          draft = '';
          replyTo = null;
        });
      }}
    />
  </div>
  {/if}
</div>

<style>
  .chat {
    display: flex;
    flex-direction: column;
    /* --site-nav: the site's nav above. --pwa-top: the room kept for the app's "new version" card
       while it is up (PwaLayer). */
    height: calc(100dvh - var(--site-nav) - 48px - 2 * var(--space-lg) - var(--pwa-top, 0px));
    min-height: 420px;
  }
  @media (max-width: 899px) {
    .chat {
      height: calc(100dvh - var(--site-nav) - 72px - 2 * var(--space-lg) - env(safe-area-inset-bottom) - var(--pwa-top, 0px));
    }
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
  }
  .titles {
    flex: 1;
    min-width: 0;
  }
  h1 {
    font-size: var(--text-lg);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .titles p {
    font-size: var(--text-sm);
    color: var(--ink-soft);
  }
  .enc {
    display: flex;
    justify-content: center;
    padding: var(--space-sm) 0;
    border-bottom: 1px solid var(--line);
  }
  .sk,
  .empty {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: var(--space-md);
    padding: var(--space-lg) 0;
  }
  .composer {
    padding-top: var(--space-sm);
  }
</style>
