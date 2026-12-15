<!--
  Renders a group page once its group is known: a loading shape while the handle resolves and the
  group loads, "not found" for a group that does not exist or that the viewer may not see, and the
  error otherwise. `children` gets the group's DID and view.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import InlineError from '#lib/social/ui/InlineError.svelte';
  import { retry } from '#lib/social/data/retry.ts';
  import type { GroupView } from '#lib/social/types.ts';
  import GroupLoading from './GroupLoading.svelte';
  import GroupNotFound from './GroupNotFound.svelte';
  import { groupPage } from './data.svelte.ts';

  let { handle, children }: { handle: string; children: Snippet<[{ did: string; view: GroupView }]> } = $props();
  const page = $derived(groupPage(handle));
</script>

{#if page.state === 'ready'}
  {@render children({ did: page.did, view: page.view })}
{:else if page.state === 'loading'}
  <GroupLoading />
{:else if page.state === 'error'}
  <InlineError message={page.message} onretry={retry} />
{:else}
  <GroupNotFound />
{/if}
