<!--
  Shown instead of a social page to a signed-in member whose account cannot use groups and chat
  yet, in one of two cases the API names:
  - `consent` (SocialConsentNeeded): their sign-in did not grant the group permissions. Signing in
    again asks for them, and brings them back to `returnTo`.
  - `unsupported` (SocialUnsupported): their account's server does not support group spaces.
  Either way the rest of the site still works for them, and the page says so.
-->
<script lang="ts">
  import Button from '../ui/Button.svelte';
  import { loginPath } from '../paths.ts';

  interface Props {
    reason: 'consent' | 'unsupported';
    /** The social page they asked for, to come back to after signing in again. */
    returnTo: string;
  }

  let { reason, returnTo }: Props = $props();
</script>

<main id="main" class="blocked">
  <section class="card" aria-labelledby="blocked-title">
    {#if reason === 'consent'}
      <h1 id="blocked-title">Groups and chat need one more permission</h1>
      <p>
        Your posts, comments and chats are saved in your own account, so Dog Park needs your permission to write them there. Sign in again and
        approve it to carry on.
      </p>
      <div class="actions">
        <Button variant="primary" href={loginPath(returnTo)} icon="lock">Sign in again</Button>
        <Button variant="ghost" href="/">Back to Dog Park</Button>
      </div>
    {:else}
      <h1 id="blocked-title">Groups aren’t available for your account yet</h1>
      <p>
        Your account is on a server that doesn’t support groups yet, so Dog Park can’t save posts or chats there. The rest of the site works as
        usual: your profile, your onions and the member directory.
      </p>
      <h2>What you can do</h2>
      <ul>
        <li>Keep using this account for everything else. Groups will open for it once its server supports them.</li>
        <li>If you also have an account on a server that supports groups, such as Dog Park’s own, sign out and sign in with that one.</li>
      </ul>
      <div class="actions">
        <Button variant="primary" href="/profile">Go to your profile</Button>
        <Button variant="ghost" href="/members">See the members</Button>
      </div>
    {/if}
  </section>
</main>

<style>
  .blocked {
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
  h2 {
    margin-top: var(--space-sm);
    font-size: var(--text-md);
  }
  p,
  li {
    color: var(--ink-soft);
  }
  ul {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding-left: var(--space-xl);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
    margin-top: var(--space-sm);
  }
</style>
