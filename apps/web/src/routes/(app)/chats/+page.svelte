<!-- The person's encrypted chats. -->
<script lang="ts">
  import ChatsScreen from '#lib/screens/chats/ChatsScreen.svelte';
  import { chatsData } from './data.svelte.ts';

  const data = chatsData();
</script>

<svelte:head><title>Chats · Dog Park</title></svelte:head>
<ChatsScreen {...data} />
