<!-- Events across the person's groups. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import EventsScreen from '#lib/social/screens/events/EventsScreen.svelte';
  import { eventsData } from './data.svelte.ts';

  const data = eventsData();
</script>

<svelte:head><title>{titled('Events')}</title></svelte:head>
<EventsScreen {...data} />
