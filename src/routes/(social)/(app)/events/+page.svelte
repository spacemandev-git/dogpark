<!-- Events across the person's groups. -->
<script lang="ts">
  import EventsScreen from '#lib/social/screens/events/EventsScreen.svelte';
  import { eventsData } from './data.svelte.ts';

  const data = eventsData();
</script>

<svelte:head><title>Events · Dog Park</title></svelte:head>
<EventsScreen {...data} />
