<!-- Restore the chat key on this device with the recovery passphrase, or set chat up again. -->
<script lang="ts">
  import ChatLockedScreen from '#lib/social/screens/chats/ChatLockedScreen.svelte';
  import { unlockData } from '../data.svelte.ts';

  const data = unlockData();
</script>

<svelte:head><title>Unlock chats · Dog Park</title></svelte:head>
<ChatLockedScreen {...data} />
