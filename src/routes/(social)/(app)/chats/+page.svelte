<!-- The person's encrypted chats. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import ChatsScreen from '#lib/social/screens/chats/ChatsScreen.svelte';
  import { chatsData } from './data.svelte.ts';

  const data = chatsData();
</script>

<svelte:head><title>{titled('Chats')}</title></svelte:head>
<ChatsScreen {...data} />
