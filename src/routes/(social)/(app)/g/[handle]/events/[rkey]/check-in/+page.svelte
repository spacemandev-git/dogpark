<!-- Door check-in: scan tickets with the camera or type a code. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import CheckInScreen from '#lib/social/screens/events/CheckInScreen.svelte';
  import EventMissing from '../EventMissing.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../../GroupGate.svelte';
  import { checkInData } from '../../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<svelte:head><title>{titled('Check-in')}</title></svelte:head>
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
