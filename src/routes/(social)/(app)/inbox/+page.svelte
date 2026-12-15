<!-- Chats and channels in one list; the narrow layout's stand-in for the wide sidebar. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import InboxScreen from '#lib/social/screens/InboxScreen.svelte';
  import { inboxData } from '../data.svelte.ts';

  const data = inboxData();
</script>

<svelte:head><title>{titled('Chats and channels')}</title></svelte:head>
<InboxScreen {...data} />
