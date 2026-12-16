<!--
  On a community's own domain, where something of the person's is instead: their chats, and groups
  from outside the community, are only at the community's address on the platform (the server
  refuses them here, `own-domain.ts` in the API). One plain line and a link there. Shows nothing
  at that address itself.
-->
<script lang="ts">
  import { page } from '$app/state';
  import { communityName, currentCommunity } from '../community.svelte.ts';

  interface Props {
    /** What is not here, as the start of a sentence: "Your chats", "Groups from other communities". */
    what: string;
    /** The path to open there; this page's own by default. */
    path?: string;
  }

  let { what, path }: Props = $props();
  const there = $derived(currentCommunity()?.elsewhere ?? null);
  const href = $derived(there ? `${there}${path ?? page.url.pathname + page.url.search}` : '');
  const host = $derived(there ? new URL(there).host : '');
</script>

{#if there}
  <p class="elsewhere">
    {what} are not shown on {page.url.host}, which {communityName()} runs on its own domain.
    <a {href}>Open them at {host}</a>
  </p>
{/if}

<style>
  .elsewhere {
    margin: 0;
    padding: var(--space-lg);
    border-radius: var(--radius-lg);
    background: var(--surface-alt);
    line-height: 1.5;
  }
  a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    font-weight: 600;
  }
</style>
