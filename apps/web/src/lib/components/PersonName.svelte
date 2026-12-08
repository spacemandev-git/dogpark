<!-- A person's display name with their role flairs and, optionally, their handle. -->
<script lang="ts">
  import type { RoleRow, UserRow } from '@dogpark/stdb';
  import FlairBadge from '../ui/FlairBadge.svelte';
  import { isFlairColor } from '../rows.ts';

  interface Props {
    user?: UserRow;
    flairs?: readonly RoleRow[];
    showHandle?: boolean;
    /** Show at most this many flairs. */
    maxFlairs?: number;
  }

  let { user, flairs = [], showHandle = false, maxFlairs = 2 }: Props = $props();
</script>

<span class="person">
  <span class="name">{user?.displayName || user?.handle || 'Someone'}</span>
  {#each flairs.slice(0, maxFlairs) as role (role.id)}
    {#if isFlairColor(role.color)}<FlairBadge name={role.name} color={role.color} emoji={role.emoji} />{/if}
  {/each}
  {#if showHandle && user}<span class="handle">@{user.handle}</span>{/if}
</span>

<style>
  .person {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 2px 6px;
    min-width: 0;
  }
  .name {
    font-weight: var(--weight-bold);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .handle {
    color: var(--ink-soft);
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }
</style>
