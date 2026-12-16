<!-- Shown in place of a group elsewhere whose home did not answer. Only this group is affected. -->
<script lang="ts">
  import Button from '#lib/social/ui/Button.svelte';
  import EmptyState from '#lib/social/ui/EmptyState.svelte';
  import type { RemoteGroup } from '@dogpark/shared';
  import { retryHome } from './data.svelte.ts';

  let { group }: { group: RemoteGroup } = $props();
  let trying = $state(false);

  async function again() {
    trying = true;
    await retryHome(group.home);
    trying = false;
  }
</script>

<EmptyState icon="alert" title="We could not reach {group.home} just now" body="{group.name} lives there. Your other groups are not affected.">
  {#snippet action()}<Button icon="refresh" loading={trying} onclick={again}>Try again</Button>{/snippet}
</EmptyState>
