<!-- An event's admin view: attendance requests, guest list and check-ins. -->
<script lang="ts">
  import EventAdminScreen from '#lib/social/screens/events/EventAdminScreen.svelte';
  import EventMissing from '../EventMissing.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../../GroupGate.svelte';
  import { eventAdminData } from '../../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<svelte:head><title>Manage event · Dog Park</title></svelte:head>
<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key `${did}/${params.rkey}`}
      {@const data = eventAdminData(did, () => view, params.rkey)}
      {#if data.event}
        <EventAdminScreen {...data} event={data.event} />
      {:else}
        <EventMissing status={data.status} />
      {/if}
    {/key}
  {/snippet}
</GroupGate>
