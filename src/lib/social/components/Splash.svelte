<!--
  Shown while the app finds out who is signed in, or while it moves someone to the right page. The
  installed app can open with no network; then it says so and carries on when the network is back.
-->
<script lang="ts">
  import { pwa } from '../data/pwa.svelte.ts';
  import { communityName } from '../community.svelte.ts';
  import Spinner from '../ui/Spinner.svelte';
  import Logo from './Logo.svelte';
</script>

<div class="splash" aria-busy="true">
  <Logo size={48} />
  {#if pwa.offline}
    <p class="muted" role="status">You’re offline. {communityName()} will open as soon as you’re back online.</p>
  {:else}
    <p class="muted"><Spinner size={18} /> Loading {communityName()}…</p>
  {/if}
</div>

<style>
  .splash {
    /* The screen under the site's nav. */
    min-height: calc(100dvh - var(--site-nav));
    display: grid;
    place-content: center;
    justify-items: center;
    gap: var(--space-lg);
    background: var(--bg);
  }
  p {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    margin: 0;
    max-width: 32ch;
    padding: 0 var(--space-lg);
    text-align: center;
  }
</style>
