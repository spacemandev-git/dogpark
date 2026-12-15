<!-- Chats and channels in one list; the narrow layout's stand-in for the wide sidebar. -->
<script lang="ts">
  import InboxScreen from '#lib/social/screens/InboxScreen.svelte';
  import { inboxData } from '../data.svelte.ts';

  const data = inboxData();
</script>

<svelte:head><title>Chats and channels · Dog Park</title></svelte:head>
<InboxScreen {...data} />
