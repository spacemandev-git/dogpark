<!-- The encrypted chats list. When this device has no key yet, it explains how to unlock instead. -->
<script lang="ts">
  import Avatar from '../../ui/Avatar.svelte';
  import Banner from '../../ui/Banner.svelte';
  import Button from '../../ui/Button.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import Tag from '../../ui/Tag.svelte';
  import Icon from '../../icons/Icon.svelte';
  import PageHeader from '../../components/PageHeader.svelte';
  import { relativeTime } from '../../format.ts';
  import { chatPath } from '../../paths.ts';
  import type { ChatKeyState, ChatPreview, LoadStatus } from '../../types.ts';
  import EncryptedBadge from './EncryptedBadge.svelte';

  interface Props {
    chats: readonly ChatPreview[];
    status: LoadStatus;
    keyState: ChatKeyState;
    now?: number;
    onretry: () => void;
  }

  let { chats, status, keyState, now, onretry }: Props = $props();
  const sorted = $derived([...chats].sort((a, b) => (b.lastMessage?.createdAt ?? b.chat.createdAt) - (a.lastMessage?.createdAt ?? a.chat.createdAt)));
</script>

<PageHeader title="Chats">
  {#snippet actions()}{#if keyState === 'ready'}<Button variant="primary" icon="plus" href="/chats/new">New chat</Button>{/if}{/snippet}
</PageHeader>
<div class="stack">
  <EncryptedBadge />
  {#if keyState === 'notSetUp'}
    <EmptyState icon="lock" title="Set up encrypted chat" body="Choose a recovery passphrase to start chatting privately. Only the people in a chat can read it.">
      {#snippet action()}<Button variant="primary" href="/onboarding?step=chat">Set up chat</Button>{/snippet}
    </EmptyState>
  {:else if keyState === 'locked'}
    <Banner tone="info" icon="key" title="Unlock your chats on this device">
      Enter your recovery passphrase to read and send messages here.
      {#snippet action()}<Button size="sm" variant="primary" href="/chats/unlock">Unlock</Button>{/snippet}
    </Banner>
  {/if}
  {#if keyState !== 'notSetUp'}
    {#if status === 'loading'}
      {#each { length: 4 }, i (i)}<div class="row"><Skeleton circle width="48px" /><Skeleton lines={2} /></div>{/each}
    {:else if status === 'error'}
      <InlineError message="Chats could not be loaded." {onretry} />
    {:else if sorted.length === 0}
      <EmptyState icon="chat" title="No chats yet" body="Message someone from one of your groups, or start a group chat.">
        {#snippet action()}<Button href="/chats/new" icon="plus">New chat</Button>{/snippet}
      </EmptyState>
    {:else}
      <ul class="list" role="list">
        {#each sorted as c (c.chat.id)}
          <li>
            <a class="chat" href={chatPath(c.chat.id)}>
              {#if c.chat.kind === 'dm' && c.others[0]}
                <Avatar name={c.others[0].displayName} seed={c.others[0].did} src={c.others[0].avatarUrl} size={48} />
              {:else}
                <Avatar name={c.title} seed={c.chat.id} size={48} shape="rounded" />
              {/if}
              <span class="text">
                <span class="name">
                  <span class="title">{c.title}</span>{#if c.muted}<Icon name="bell" size={14} label="Muted" />{/if}
                  {#if c.changedKeys?.length}<Tag tone="warning" icon="key">Key changed</Tag>{/if}
                </span>
                <span class={['preview', { unread: c.unread > 0 }]}>
                  {#if keyState === 'locked'}<Icon name="lock" size={14} /> Locked on this device{:else if c.lastMessage}{c.lastMessage.text}{:else}No messages yet{/if}
                </span>
              </span>
              <span class="side">
                {#if c.lastMessage}<span class="time">{relativeTime(c.lastMessage.createdAt, now)}</span>{/if}
                {#if c.unread}<span class="badge">{c.unread}<span class="visually-hidden"> unread</span></span>{/if}
              </span>
            </a>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</div>

<style>
  .list {
    margin: 0;
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
    overflow: hidden;
  }
  .list li + li {
    border-top: 1px solid var(--line);
  }
  .chat {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-md) var(--space-lg);
    color: var(--ink);
    text-decoration: none;
    min-height: 72px;
  }
  .chat:hover {
    background: var(--surface-alt);
  }
  .chat:focus-visible {
    outline-offset: -3px;
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .name {
    display: flex;
    gap: 6px;
    align-items: center;
    min-width: 0;
    font-weight: var(--weight-bold);
  }
  .title {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .preview {
    color: var(--ink-soft);
    font-size: var(--text-sm);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .preview.unread {
    color: var(--ink);
    font-weight: var(--weight-semibold);
  }
  .side {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 4px;
  }
  .time {
    font-size: var(--text-xs);
    color: var(--ink-soft);
  }
  .badge {
    min-width: 22px;
    height: 22px;
    padding: 0 6px;
    border-radius: var(--radius-pill);
    background: var(--primary-strong);
    color: var(--on-primary);
    font-size: var(--text-xs);
    font-weight: var(--weight-bold);
    line-height: 22px;
    text-align: center;
  }
</style>
