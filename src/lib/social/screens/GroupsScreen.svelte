<!-- Groups: search the community's groups, browse them, the person's own, and (in `outside`) those they added from other communities. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { ViewerGroupStatus } from '@dogpark/shared';
  import type { GroupRow } from '@dogpark/index';
  import Button from '../ui/Button.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import InlineError from '../ui/InlineError.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import TextField from '../ui/TextField.svelte';
  import GroupCard from '../components/GroupCard.svelte';
  import PageHeader from '../components/PageHeader.svelte';
  import { groupPath } from '../paths.ts';
  import type { LoadStatus } from '../types.ts';

  interface Props {
    query?: string;
    /** Null until a search has run. */
    results: readonly GroupRow[] | null;
    searchStatus?: LoadStatus;
    myGroups: readonly GroupRow[];
    suggested: readonly GroupRow[];
    suggestedStatus?: LoadStatus;
    statusOf: (groupDid: string) => ViewerGroupStatus;
    onsearch: (query: string) => void;
    onretry?: () => void;
    /** The community's name. */
    communityName: string;
    /** Whether this person may start a group here. */
    canCreate?: boolean;
    /** Groups added from other communities, shown apart. */
    outside?: Snippet;
    /** On the community's own domain: groups from elsewhere are not here. */
    ownDomain?: boolean;
  }

  let { query = $bindable(''), results, searchStatus = 'ready', myGroups, suggested, suggestedStatus = 'ready', statusOf, onsearch, onretry, communityName, canCreate = true, outside, ownDomain = false }: Props = $props();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function oninput() {
    clearTimeout(timer);
    timer = setTimeout(() => onsearch(query.trim()), 250);
  }
</script>

{#snippet grid(list: readonly GroupRow[])}
  <ul class="grid" role="list">
    {#each list as group (group.did)}
      <li><GroupCard {group} href={groupPath(group.handle)} status={statusOf(group.did)} /></li>
    {/each}
  </ul>
{/snippet}

{#snippet skeletons()}
  <div class="grid" aria-busy="true">
    {#each { length: 4 }, i (i)}<div class="sk"><Skeleton height="72px" radius="0" /><div class="sk-body"><Skeleton width="60%" height="18px" /><Skeleton lines={2} /></div></div>{/each}
  </div>
{/snippet}

<PageHeader title="Groups" subtitle={ownDomain ? `Groups in ${communityName}.` : `Groups in ${communityName}, and the ones you added from elsewhere.`}>
  {#snippet actions()}{#if canCreate}<Button variant="primary" icon="plus" href="/groups/new">Create a group</Button>{/if}{/snippet}
</PageHeader>

<form
  role="search"
  class="search"
  onsubmit={(e) => {
    e.preventDefault();
    onsearch(query.trim());
  }}
>
  <TextField label="Search groups" hideLabel icon="search" type="search" placeholder={`Search ${communityName}’s groups`} bind:value={query} {oninput} />
</form>

{#if query.trim() && results !== null}
  <section aria-labelledby="results-title" class="section">
    <h2 id="results-title" class="section-title">Results for “{query.trim()}”</h2>
    {#if searchStatus === 'loading'}
      {@render skeletons()}
    {:else if searchStatus === 'error'}
      <InlineError message="Search isn't working right now." onretry={() => onsearch(query.trim())} />
    {:else if results.length === 0}
      <EmptyState icon="search" title="No groups match" body={canCreate ? 'Try a shorter word, or start the group yourself.' : 'Try a shorter word.'}>
        {#snippet action()}{#if canCreate}<Button href="/groups/new" icon="plus">Create “{query.trim()}”</Button>{/if}{/snippet}
      </EmptyState>
    {:else}
      {@render grid(results)}
    {/if}
  </section>
{:else}
  {#if myGroups.length}
    <section aria-labelledby="mine-title" class="section">
      <h2 id="mine-title" class="section-title">Your groups</h2>
      {@render grid(myGroups)}
    </section>
  {/if}
  {@render outside?.()}
  <section aria-labelledby="suggested-title" class="section">
    <h2 id="suggested-title" class="section-title">More in {communityName}</h2>
    {#if suggestedStatus === 'loading'}
      {@render skeletons()}
    {:else if suggestedStatus === 'error'}
      <InlineError message="Suggestions could not be loaded." {onretry} />
    {:else if suggested.length === 0}
      <EmptyState icon="groups" title={myGroups.length ? `You are in every open group of ${communityName}` : `${communityName} has no public groups yet`} body={canCreate ? 'Start one for your street, club or hobby.' : `The people who run ${communityName} start its groups.`} />
    {:else}
      {@render grid(suggested)}
    {/if}
  </section>
{/if}

<style>
  .search {
    margin-bottom: var(--space-xl);
  }
  .section {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    margin-bottom: var(--space-xxl);
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr));
    gap: var(--space-md);
    margin: 0;
  }
  .grid > li {
    display: flex;
    flex-direction: column;
  }
  .grid > li > :global(*) {
    flex: 1;
  }
  .sk {
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    overflow: hidden;
    background: var(--surface);
  }
  .sk-body {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding: var(--space-lg);
  }
</style>
