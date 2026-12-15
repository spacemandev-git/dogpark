<!-- Start a 1:1 or group chat. -->
<script lang="ts">
  import NewChatScreen from '#lib/social/screens/chats/NewChatScreen.svelte';
  import { e2ee, newChatData } from '../data.svelte.ts';

  const data = newChatData();
</script>

<svelte:head><title>New chat · Dog Park</title></svelte:head>
<NewChatScreen {...data} keyState={e2ee.keyState} />
