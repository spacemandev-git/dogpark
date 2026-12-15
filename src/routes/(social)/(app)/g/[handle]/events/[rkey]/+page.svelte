<!-- An event: details, RSVP, ticket, attendees and share link. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import EventScreen from '#lib/social/screens/events/EventScreen.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';
  import { eventData } from '../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<svelte:head><title>{titled('Event')}</title></svelte:head>
<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key `${did}/${params.rkey}`}
      {@const data = eventData(did, () => view, params.rkey)}
      <EventScreen {...data} />
    {/key}
  {/snippet}
</GroupGate>
