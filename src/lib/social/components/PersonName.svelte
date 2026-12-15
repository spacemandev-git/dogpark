<!--
  A person's display name with their role flairs and, optionally, their handle. The name links to
  their profile unless `link` is off, which it must be wherever the name already sits inside a link.
-->
<script lang="ts">
  import type { RoleRow, UserRow } from '@dogpark/index';
  import FlairBadge from '../ui/FlairBadge.svelte';
  import { profilePath } from '../paths.ts';
  import { isFlairColor } from '../rows.ts';

  interface Props {
    user?: UserRow;
    flairs?: readonly RoleRow[];
    showHandle?: boolean;
    /** Show at most this many flairs. */
    maxFlairs?: number;
    link?: boolean;
  }

  let { user, flairs = [], showHandle = false, maxFlairs = 2, link = true }: Props = $props();
</script>

<span class="person">
  {#if link && user}
    <a class="name" href={profilePath(user.handle)}>{user.displayName || user.handle}</a>
  {:else}
    <span class="name">{user?.displayName || user?.handle || 'Someone'}</span>
  {/if}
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
  a.name {
    color: inherit;
    text-decoration: none;
  }
  a.name:hover {
    text-decoration: underline;
  }
  .handle {
    color: var(--ink-soft);
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }
</style>
