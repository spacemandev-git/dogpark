<!-- Door check-in: scan tickets with the camera or type a code. -->
<script lang="ts">
  import CheckInScreen from '#lib/social/screens/events/CheckInScreen.svelte';
  import EventMissing from '../EventMissing.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../../GroupGate.svelte';
  import { checkInData } from '../../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<svelte:head><title>Check-in · Dog Park</title></svelte:head>
<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key `${did}/${params.rkey}`}
      {@const data = checkInData(did, () => view, params.rkey)}
      {#if data.event}
        <CheckInScreen {...data} event={data.event} />
      {:else}
        <EventMissing status={data.status} />
      {/if}
    {/key}
  {/snippet}
</GroupGate>
