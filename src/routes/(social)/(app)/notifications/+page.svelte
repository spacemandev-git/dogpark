<!-- Notifications. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import NotificationsScreen from '#lib/social/screens/NotificationsScreen.svelte';
  import { notificationsData } from './data.svelte.ts';

  const data = notificationsData();
</script>

<svelte:head><title>{titled('Notifications')}</title></svelte:head>
<NotificationsScreen {...data} />
