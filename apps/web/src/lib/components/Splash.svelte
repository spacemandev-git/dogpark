<!-- Shown while the app finds out who is signed in, or while it moves someone to the right page. -->
<script lang="ts">
  import Spinner from '../ui/Spinner.svelte';
  import Logo from './Logo.svelte';
</script>

<div class="splash" aria-busy="true">
  <Logo size={48} />
  <p class="muted"><Spinner size={18} /> Loading Dog Park…</p>
</div>

<style>
  .splash {
    min-height: 100dvh;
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
  }
</style>
