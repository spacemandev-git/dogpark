<!--
  Every chat page. On a community's own domain chats are not here (the server refuses them, and
  the chat key with them): a line says where they are instead.
-->
<script lang="ts">
  import Elsewhere from '#lib/social/components/Elsewhere.svelte';
  import { currentCommunity } from '#lib/social/community.svelte.ts';
  import type { LayoutProps } from './$types';

  let { children }: LayoutProps = $props();
  const elsewhere = $derived(Boolean(currentCommunity()?.elsewhere));
</script>

{#if elsewhere}
  <div class="page"><Elsewhere what="Your chats" /></div>
{:else}
  {@render children()}
{/if}

<style>
  .page {
    padding: var(--space-lg);
  }
</style>
