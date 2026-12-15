<!-- A group's live chat channels, for members. Holders of `manageChannels` can add one. -->
<script lang="ts">
  import { hasPower } from '@dogpark/shared';
  import type { ChannelRow } from '@dogpark/index';
  import Button from '../../ui/Button.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import Tag from '../../ui/Tag.svelte';
  import Icon from '../../icons/Icon.svelte';
  import { relativeTime } from '../../format.ts';
  import { channelPath, groupPath } from '../../paths.ts';
  import { parseStringList } from '../../rows.ts';
  import type { GroupView, LoadStatus } from '../../types.ts';

  interface Props {
    view: GroupView;
    channels: readonly ChannelRow[];
    unreadOf: (channelId: string) => number;
    status: LoadStatus;
    now?: number;
  }

  let { view, channels, unreadOf, status, now }: Props = $props();
  const canManage = $derived(hasPower(view.powers, 'manageChannels'));
  const roleName = (id: string) => view.roles.find((r) => r.roleId === id)?.name ?? id;
</script>

{#if view.status !== 'member'}
  <EmptyState icon="hash" title="Channels are for members" body="Join the group to chat live with other members." />
{:else}
  <div class="stack">
    {#if canManage}
      <div class="bar"><Button variant="primary" size="sm" icon="plus" href={groupPath(view.group.handle, 'channels/new')}>New channel</Button></div>
    {/if}
    {#if status === 'loading'}
      {#each { length: 3 }, i (i)}<Skeleton height="72px" radius="var(--radius-lg)" />{/each}
    {:else if channels.length === 0}
      <EmptyState icon="hash" title="No channels yet" body={canManage ? 'Channels are live chat rooms for the group. Start with a general one.' : 'Admins can add live chat channels here.'} />
    {:else}
      <ul class="list" role="list">
        {#each channels as channel (channel.id)}
          {@const unread = unreadOf(channel.id)}
          {@const restricted = parseStringList(channel.readRoles)}
          <li>
            <a class="channel" href={channelPath(view.group.handle, channel.id)}>
              <span class="hash"><Icon name="hash" /></span>
              <span class="text">
                <span class="name">{channel.name}</span>
                {#if channel.description}<span class="desc">{channel.description}</span>{/if}
                {#if restricted.length}<span><Tag icon="lock">{restricted.map(roleName).join(', ')} only</Tag></span>{/if}
              </span>
              <span class="side">
                {#if channel.lastMessageAt}<span class="time">{relativeTime(channel.lastMessageAt, now)}</span>{/if}
                {#if unread}<span class="badge">{unread}<span class="visually-hidden"> unread</span></span>{/if}
              </span>
            </a>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

<style>
  .bar {
    display: flex;
    justify-content: flex-end;
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    margin: 0;
  }
  .channel {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-md) var(--space-lg);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
    text-decoration: none;
  }
  .channel:hover {
    border-color: var(--control-line);
  }
  .hash {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    border-radius: var(--radius-md);
    background: var(--accent-mint-fill);
    color: var(--accent-mint-ink);
    flex: none;
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .name {
    font-weight: var(--weight-bold);
  }
  .desc {
    color: var(--ink-soft);
    font-size: var(--text-sm);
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
    min-width: 24px;
    height: 24px;
    padding: 0 7px;
    border-radius: var(--radius-pill);
    background: var(--primary-strong);
    color: var(--on-primary);
    font-size: var(--text-xs);
    font-weight: var(--weight-bold);
    line-height: 24px;
    text-align: center;
  }
</style>
