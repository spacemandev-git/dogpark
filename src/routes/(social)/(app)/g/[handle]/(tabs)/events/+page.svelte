<!-- A group's Events tab. -->
<script lang="ts">
  import GroupEventsTab from '#lib/social/screens/group/GroupEventsTab.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';
  import { eventsTabData } from '../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key did}
      {@const data = eventsTabData(did)}
      <GroupEventsTab {view} {...data} />
    {/key}
  {/snippet}
</GroupGate>
