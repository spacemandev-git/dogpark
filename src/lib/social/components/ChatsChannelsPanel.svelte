<!--
  The chats and channels list: the right sidebar on wide screens and the Chats tab on phones. On a
  community's own domain chats are not here, and their place says where they are.
-->
<script lang="ts">
  import Avatar from '../ui/Avatar.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import InlineError from '../ui/InlineError.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import Icon from '../icons/Icon.svelte';
  import { currentCommunity } from '../community.svelte.ts';
  import { relativeTime } from '../format.ts';
  import { channelPath, chatPath } from '../paths.ts';
  import type { ChannelPreview, ChatPreview, LoadStatus } from '../types.ts';

  interface Props {
    chats: readonly ChatPreview[];
    channels: readonly ChannelPreview[];
    status?: LoadStatus;
    currentPath?: string;
    now?: number;
    headingLevel?: 2 | 3;
    onretry?: () => void;
  }

  let { chats, channels, status = 'ready', currentPath = '', now, headingLevel = 2, onretry }: Props = $props();
  const elsewhere = $derived(currentCommunity()?.elsewhere ?? null);
  const sortedChats = $derived([...chats].sort((a, b) => (b.lastMessage?.createdAt ?? b.chat.createdAt) - (a.lastMessage?.createdAt ?? a.chat.createdAt)));
  const byGroup = $derived.by(() => {
    const groups = new Map<string, ChannelPreview[]>();
    for (const c of channels) groups.set(c.group.did, [...(groups.get(c.group.did) ?? []), c]);
    return [...groups.values()];
  });
</script>

<div class="panel" aria-busy={status === 'loading'}>
  <section aria-labelledby="panel-chats">
    <div class="head">
      <svelte:element this={`h${headingLevel}`} id="panel-chats" class="title"><Icon name="lock" size={16} /> Chats</svelte:element>
      {#if !elsewhere}<IconButton icon="plus" label="New chat" href="/chats/new" size={36} />{/if}
    </div>
    {#if elsewhere}
      <p class="empty">Your chats are not shown here. <a href={`${elsewhere}/chats`}>Open them at {new URL(elsewhere).host}</a></p>
    {:else if status === 'loading'}
      {#each { length: 3 }, i (i)}
        <div class="sk-row"><Skeleton circle width="36px" /><Skeleton lines={2} /></div>
      {/each}
    {:else if status === 'error'}
      <InlineError message="Chats could not be loaded." {onretry} />
    {:else if sortedChats.length === 0}
      <p class="empty">No chats yet. Start one with someone from your groups.</p>
    {:else}
      <ul role="list">
        {#each sortedChats as c (c.chat.id)}
          {@const href = chatPath(c.chat.id)}
          <li>
            <a {href} class="item" aria-current={currentPath.startsWith(href) ? 'page' : undefined}>
              {#if c.chat.kind === 'dm' && c.others[0]}
                <Avatar name={c.others[0].displayName} seed={c.others[0].did} src={c.others[0].avatarUrl} size={36} />
              {:else}
                <Avatar name={c.title} seed={c.chat.id} size={36} shape="rounded" />
              {/if}
              <span class="text">
                <span class="name">{c.title}</span>
                {#if c.changedKeys?.length}
                  <span class="preview changed"><Icon name="key" size={12} /> {c.changedKeys.length === 1 ? `${c.changedKeys[0]!.displayName}'s key changed` : 'Encryption keys changed'}</span>
                {:else if c.lastMessage}<span class="preview">{c.lastMessage.text}</span>{/if}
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
  </section>

  <section aria-labelledby="panel-channels">
    <div class="head">
      <svelte:element this={`h${headingLevel}`} id="panel-channels" class="title"><Icon name="hash" size={16} /> Channels</svelte:element>
    </div>
    {#if status === 'loading'}
      {#each { length: 3 }, i (i)}
        <div class="sk-row"><Skeleton width="36px" height="36px" /><Skeleton /></div>
      {/each}
    {:else if status === 'ready' && channels.length === 0}
      <p class="empty">Channels from your groups show up here.</p>
    {:else if status === 'ready'}
      {#each byGroup as list (list[0]!.group.did)}
        <p class="group-name">{list[0]!.group.name}</p>
        <ul role="list">
          {#each list as c (c.channel.id)}
            {@const href = channelPath(c.group.handle, c.channel.id)}
            <li>
              <a {href} class={['item', 'channel', { unread: c.unread > 0 }]} aria-current={currentPath === href ? 'page' : undefined}>
                <span class="hash"><Icon name="hash" size={18} /></span>
                <span class="text"><span class="name">{c.channel.name}</span></span>
                {#if c.unread}<span class="badge">{c.unread > 99 ? '99+' : c.unread}<span class="visually-hidden"> unread</span></span>{/if}
              </a>
            </li>
          {/each}
        </ul>
      {/each}
    {/if}
  </section>
</div>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-xl);
  }
  section {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .title {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--text-sm);
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--ink-soft);
  }
  ul {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
  }
  .item {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    min-height: 48px;
    padding: var(--space-xs) var(--space-sm);
    border-radius: var(--radius-md);
    color: var(--ink);
    text-decoration: none;
  }
  .item:hover {
    background: var(--surface-alt);
  }
  .item[aria-current='page'] {
    background: var(--primary);
    color: var(--primary-ink);
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .name {
    font-weight: var(--weight-semibold);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .channel.unread .name {
    font-weight: 800;
  }
  .preview.changed {
    color: var(--ink);
    font-weight: var(--weight-semibold);
  }
  .preview {
    font-size: var(--text-sm);
    color: var(--ink-soft);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .item[aria-current='page'] .preview,
  .item[aria-current='page'] .time {
    color: inherit;
  }
  .side {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 2px;
  }
  .time {
    font-size: var(--text-xs);
    color: var(--ink-soft);
  }
  .hash {
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-radius: 10px;
    background: var(--surface-alt);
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
  .group-name {
    font-size: var(--text-xs);
    font-weight: var(--weight-bold);
    color: var(--ink-soft);
    padding: var(--space-sm) var(--space-sm) 0;
  }
  .empty {
    font-size: var(--text-sm);
    color: var(--ink-soft);
    padding: var(--space-sm);
  }
  .empty a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    font-weight: var(--weight-semibold);
  }
  .sk-row {
    display: flex;
    gap: var(--space-sm);
    align-items: center;
    padding: var(--space-xs) var(--space-sm);
  }
</style>
