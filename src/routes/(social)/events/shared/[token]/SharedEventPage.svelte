<!-- One share link's page: loads the preview once the person is signed in. -->
<script lang="ts">
  import SharedEventScreen from '#lib/social/screens/events/SharedEventScreen.svelte';
  import { sharedEventData } from './data.svelte.ts';

  let { token }: { token: string } = $props();
  // svelte-ignore state_referenced_locally
  const data = sharedEventData(token);
  $effect(() => data.load());
</script>

<svelte:head><title>{data.preview?.event.name ?? 'Event'} · Dog Park</title></svelte:head>
<SharedEventScreen {...data} />
