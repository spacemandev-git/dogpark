<!-- Notifications. -->
<script lang="ts">
  import NotificationsScreen from '#lib/social/screens/NotificationsScreen.svelte';
  import { notificationsData } from './data.svelte.ts';

  const data = notificationsData();
</script>

<svelte:head><title>Notifications · Dog Park</title></svelte:head>
<NotificationsScreen {...data} />
