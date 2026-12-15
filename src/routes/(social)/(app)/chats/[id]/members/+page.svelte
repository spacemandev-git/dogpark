<!-- A chat's members: add, remove, roles, mute, leave. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import ChatMembersScreen from '#lib/social/screens/chats/ChatMembersScreen.svelte';
  import type { PageProps } from './$types';
  import ChatGate from '../../ChatGate.svelte';
  import { chatMembersData } from '../../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<svelte:head><title>{titled('People in this chat')}</title></svelte:head>
<ChatGate id={params.id}>
  {#snippet children(getChat)}
    {@const data = chatMembersData(params.id, getChat)}
    <ChatMembersScreen {...data} />
  {/snippet}
</ChatGate>
