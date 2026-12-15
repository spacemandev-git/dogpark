<!--
  Shown instead of a social page when the social API gives no answer at startup: the network is
  down, or the site answers 503 because the community did not start. Who is signed in is not
  known then, so this is neither the signed-out nor a blocked screen. It says what still works and
  offers to try again; the social layout also tries again on its own, waiting longer each time.
-->
<script lang="ts">
  import Button from '../ui/Button.svelte';

  interface Props {
    /** What failed, as the client says it (no connection, or the server did not answer). */
    message: string;
    /** A try is under way. */
    trying?: boolean;
    /** Seconds until the next automatic try, or null when none is waiting. */
    retryIn?: number | null;
    onretry?: () => void;
  }

  let { message, trying = false, retryIn = null, onretry }: Props = $props();
</script>

<main id="main" class="unavailable">
  <section class="card" aria-labelledby="unavailable-title">
    <h1 id="unavailable-title">Community is not available right now</h1>
    <p>Groups, events and chats could not be loaded. {message}</p>
    <p>The rest of the site still works: your profile, your onions and the member directory.</p>
    <p class="status" role="status">
      {#if trying}
        Trying again…
      {:else if retryIn !== null}
        Trying again on its own in {retryIn} {retryIn === 1 ? 'second' : 'seconds'}.
      {/if}
    </p>
    <div class="actions">
      <Button variant="primary" icon="refresh" loading={trying} disabled={trying} onclick={onretry}>Try again</Button>
      <Button variant="ghost" href="/members">See the members</Button>
      <Button variant="ghost" href="/">Back to Dog Park</Button>
    </div>
  </section>
</main>

<style>
  .unavailable {
    /* The screen under the site's nav. */
    min-height: calc(100dvh - var(--site-nav));
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-xl);
    padding: var(--space-xl) var(--space-lg) calc(var(--space-xl) + env(safe-area-inset-bottom));
  }
  .card {
    width: 100%;
    max-width: 34rem;
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-xl);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
  }
  h1 {
    font-size: var(--text-xl);
  }
  p {
    color: var(--ink-soft);
  }
  .status {
    min-height: 1.5em;
    font-size: var(--text-sm);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
  }
</style>
