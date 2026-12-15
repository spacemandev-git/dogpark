<!-- What an event's admin pages show while the event loads, or when it cannot be found. -->
<script lang="ts">
  import EmptyState from '#lib/social/ui/EmptyState.svelte';
  import InlineError from '#lib/social/ui/InlineError.svelte';
  import Skeleton from '#lib/social/ui/Skeleton.svelte';
  import { retry } from '#lib/social/data/retry.ts';
  import type { LoadStatus } from '#lib/social/types.ts';

  let { status }: { status: LoadStatus } = $props();
</script>

{#if status === 'loading'}
  <div aria-busy="true"><Skeleton width="60%" height="28px" /><Skeleton lines={4} /></div>
{:else if status === 'error'}
  <InlineError message="This event could not be loaded." onretry={retry} />
{:else}
  <EmptyState icon="calendar" title="Event not found" body="It may have been deleted, or it belongs to a group you aren't in." />
{/if}
