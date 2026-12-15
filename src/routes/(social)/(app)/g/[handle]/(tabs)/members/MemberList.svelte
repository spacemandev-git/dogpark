<!--
  A group's member list at any size, for the Members tab and the admin's members page: search by
  name or handle on the server, the list in its one order (those who run the group, other powers,
  other roles, everyone else, by name), more on request, and the viewer's own row pinned on top
  until the list reaches it. `actions` adds what each row offers.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { RoleRow } from '@dogpark/index';
  import Avatar from '#lib/social/ui/Avatar.svelte';
  import EmptyState from '#lib/social/ui/EmptyState.svelte';
  import InlineError from '#lib/social/ui/InlineError.svelte';
  import LoadMore from '#lib/social/ui/LoadMore.svelte';
  import Skeleton from '#lib/social/ui/Skeleton.svelte';
  import TextField from '#lib/social/ui/TextField.svelte';
  import PersonName from '#lib/social/components/PersonName.svelte';
  import { profilePath } from '#lib/social/paths.ts';
  import { flairsFor, memberRoleIds } from '#lib/social/rows.ts';
  import type { MemberView } from '#lib/social/types.ts';
  import type { MemberListData } from '../data.svelte.ts';

  interface Props {
    list: MemberListData;
    roles: readonly RoleRow[];
    /** Next to the search field, such as "Manage" or "Invite". */
    toolbar?: Snippet;
    /** Under each name, such as when they joined. */
    detail?: Snippet<[MemberView]>;
    /** At the end of each row, such as a menu. */
    actions?: Snippet<[MemberView]>;
  }

  let { list, roles, toolbar, detail, actions }: Props = $props();
  let query = $state('');
  // My own row sits on top while browsing until the list itself reaches it; a search shows it only as a match.
  const pinned = $derived(!list.query && list.me && !list.members.some((m) => m.user.did === list.me!.user.did) ? list.me : null);
  const rows = $derived(pinned ? [pinned, ...list.members] : list.members);
  const searching = $derived(query.trim() !== list.query || (list.loading && list.members.length === 0));
</script>

<div class="stack">
  <div class="bar">
    <TextField
      label="Find a member"
      hideLabel
      icon="search"
      type="search"
      placeholder="Name or handle"
      autocomplete="off"
      bind:value={query}
      oninput={() => list.onsearch(query)}
    />
    {@render toolbar?.()}
  </div>
  {#if list.status === 'loading' && rows.length === 0}
    {#each { length: 5 }, i (i)}<div class="member"><Skeleton circle width="44px" /><Skeleton width="50%" /></div>{/each}
  {:else if rows.length === 0 && searching}
    {#each { length: 3 }, i (i)}<div class="member"><Skeleton circle width="44px" /><Skeleton width="50%" /></div>{/each}
  {:else if rows.length === 0 && list.error}
    <InlineError message={list.error} onretry={list.onmore} />
  {:else if rows.length === 0}
    <EmptyState compact icon="search" title={list.query ? `No member matches “${list.query}”` : 'No members yet'} />
  {:else}
    <ul class="list" role="list">
      {#each rows as m (m.user.did)}
        <li class="member">
          <Avatar name={m.user.displayName} seed={m.user.did} src={m.user.avatarUrl} size={44} href={profilePath(m.user.handle)} />
          <div class="who">
            <PersonName user={m.user} flairs={flairsFor(memberRoleIds(m.membership), [...roles])} showHandle maxFlairs={3} />
            {@render detail?.(m)}
          </div>
          {@render actions?.(m)}
        </li>
      {/each}
    </ul>
    {#if list.error}<InlineError message={list.error} onretry={list.onmore} />{/if}
    <LoadMore hasMore={list.more} loading={list.loading && rows.length > 0} label="Show more members" onclick={list.onmore} />
  {/if}
</div>

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }
  .bar {
    display: flex;
    gap: var(--space-sm);
    align-items: flex-end;
  }
  .bar > :global(.field) {
    flex: 1;
    min-width: 0;
  }
  .list {
    display: flex;
    flex-direction: column;
    margin: 0;
    padding: 0;
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .member {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    min-height: 44px;
    padding: var(--space-md) var(--space-lg);
  }
  .member + .member {
    border-top: 1px solid var(--line);
  }
  .who {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
</style>
