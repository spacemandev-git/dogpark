<!-- One open chat. Built once per chat, so the "New" divider stays where it was when it opened. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import type { ChatSummary } from '@dogpark/client';
  import ChatScreen from '#lib/social/screens/chats/ChatScreen.svelte';
  import { chatData } from '../data.svelte.ts';

  let { id, getChat }: { id: string; getChat: () => ChatSummary } = $props();
  // svelte-ignore state_referenced_locally
  const data = chatData(id, getChat, getChat().lastReadSeq);
  let visible = $state(typeof document === 'undefined' || document.visibilityState === 'visible');

  // Reading counts only while the page is on screen; the marker moves to the newest message shown.
  $effect(() => {
    const newest = data.newestSeq;
    if (visible && data.keyState === 'ready' && newest > getChat().lastReadSeq) data.markRead(newest);
  });
</script>

<svelte:document onvisibilitychange={() => (visible = document.visibilityState === 'visible')} />
<svelte:head><title>{titled(`${data.chat.title}`)}</title></svelte:head>
<ChatScreen {...data} />
