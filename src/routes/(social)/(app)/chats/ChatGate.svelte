<!--
  Renders a chat page once the chat is known: loading while chats load, "not found" for a chat the
  person is not in (or left), and the error otherwise. `children` gets a getter for the live summary.
-->
<script lang="ts">
  import type { ChatSummary } from '@dogpark/client';
  import type { Snippet } from 'svelte';
  import InlineError from '#lib/social/ui/InlineError.svelte';
  import Skeleton from '#lib/social/ui/Skeleton.svelte';
  import { retry } from '#lib/social/data/retry.ts';
  import ChatNotFound from './[id]/ChatNotFound.svelte';
  import { chatGetter, findChat } from './data.svelte.ts';

  let { id, children }: { id: string; children: Snippet<[() => ChatSummary]> } = $props();
  const found = $derived(findChat(id));
  const ready = $derived(found.state === 'ready');
</script>

{#if ready}
  {#key id}
    {@render children(chatGetter(id, (found as { chat: ChatSummary }).chat))}
  {/key}
{:else if found.state === 'loading'}
  <div aria-busy="true"><Skeleton width="50%" height="28px" /><Skeleton lines={4} /></div>
{:else if found.state === 'error'}
  <InlineError message={found.message} onretry={retry} />
{:else}
  <ChatNotFound />
{/if}
