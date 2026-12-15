<!-- The signed-out front door: what Dog Park is, and the two ways in (a new account needs an invite code). -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { isHandle, normalizeHandle } from '@dogpark/shared';
  import Button from '../ui/Button.svelte';
  import Modal from '../ui/Modal.svelte';
  import TextField from '../ui/TextField.svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';
  import Logo from '../components/Logo.svelte';

  interface Props {
    signingIn?: boolean;
    signInError?: string | null;
    /** Where "Create account" goes: Dog Park's own sign-up on its PDS, which asks for an invite code. */
    createAccountHref: string;
    onsignin: (handle: string) => void;
    /** Extra ways in, shown under the main ones (development sign-in in a development build). */
    children?: Snippet;
  }

  let { signingIn = false, signInError = null, createAccountHref, onsignin, children }: Props = $props();
  let open = $state(false);
  let handle = $state('');
  let touched = $state(false);
  const normalized = $derived(normalizeHandle(handle));
  const localError = $derived(touched && normalized && !isHandle(normalized) ? 'That doesn’t look like a handle. It looks like name.bsky.social or yourdomain.com.' : null);

  $effect(() => {
    if (signInError) open = true;
  });

  const POINTS: { icon: IconName; title: string; body: string }[] = [
    { icon: 'groups', title: 'Groups for real places and people', body: 'Neighbourhood groups, clubs and teams, with posts, events and live channels.' },
    { icon: 'calendar', title: 'Events with tickets', body: 'RSVP, get a QR ticket, and check people in at the door.' },
    { icon: 'lock', title: 'Private chats', body: 'One-to-one and group chats are end-to-end encrypted. We can’t read them.' },
    { icon: 'globe', title: 'Yours to take with you', body: 'Built on atproto: your posts live in your own account, not locked in our app.' },
  ];
</script>

<div class="landing">
  <header class="top">
    <Logo size={40} />
    <Button variant="ghost" onclick={() => (open = true)}>Sign in</Button>
  </header>

  <section class="hero" aria-labelledby="hero-title">
    <h1 id="hero-title">Groups for the people around you.</h1>
    <p class="lede">
      Dog Park is a home for local groups: the dog walkers, the community garden, the Saturday run club. Share posts, plan events, and
      chat, with people who live nearby.
    </p>
    <div class="cta">
      <Button variant="primary" href={createAccountHref} icon="sparkle">Create account</Button>
      <Button variant="secondary" onclick={() => (open = true)}>Sign in with atproto</Button>
    </div>
    <p class="fine">
      Dog Park accounts are invite-only for now: you’ll need an invite code from someone who runs Dog Park to create one. Already on Bluesky
      or another atproto service? Sign in with that account instead. No invite or new password needed.
    </p>
    {@render children?.()}
  </section>

  <ul class="points" role="list">
    {#each POINTS as point (point.title)}
      <li>
        <span class="icon"><Icon name={point.icon} size={24} /></span>
        <h2>{point.title}</h2>
        <p>{point.body}</p>
      </li>
    {/each}
  </ul>
</div>

<Modal bind:open title="Sign in" description="Use the handle of your existing atproto account, such as a Bluesky account. You'll confirm on your own server.">
  <form
    class="stack"
    onsubmit={(e) => {
      e.preventDefault();
      touched = true;
      if (isHandle(normalized)) onsignin(normalized);
    }}
  >
    <TextField
      label="Your handle"
      bind:value={handle}
      placeholder="alex.bsky.social"
      autocomplete="username"
      autocapitalize="off"
      spellcheck={false}
      icon="at"
      error={localError ?? signInError}
      onblur={() => (touched = true)}
    />
    <Button variant="primary" type="submit" full loading={signingIn} disabled={!normalized}>Continue</Button>
    <p class="small muted">New here and have an invite code? <a href={createAccountHref}>Create a Dog Park account</a> instead.</p>
  </form>
</Modal>

<style>
  .landing {
    max-width: 1080px;
    margin: 0 auto;
    padding: var(--space-lg) var(--space-lg) var(--space-xxxl);
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .hero {
    padding: clamp(var(--space-xxl), 10vw, 120px) 0 var(--space-xxl);
    max-width: 720px;
  }
  h1 {
    font-size: clamp(2.25rem, 6vw, 3.75rem);
    font-weight: 800;
    letter-spacing: -0.02em;
    line-height: 1.08;
  }
  .lede {
    margin-top: var(--space-lg);
    font-size: var(--text-lg);
    color: var(--ink-soft);
    max-width: 56ch;
  }
  .cta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-md);
    margin-top: var(--space-xl);
  }
  .fine {
    margin-top: var(--space-md);
    font-size: var(--text-sm);
    color: var(--ink-soft);
  }
  .points {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr));
    gap: var(--space-md);
    margin: 0;
  }
  .points li {
    padding: var(--space-xl);
    border-radius: var(--radius-lg);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .points li:nth-child(1) .icon {
    background: var(--accent-green-fill);
    color: var(--accent-green-ink);
  }
  .points li:nth-child(2) .icon {
    background: var(--accent-peach-fill);
    color: var(--accent-peach-ink);
  }
  .points li:nth-child(3) .icon {
    background: var(--accent-lavender-fill);
    color: var(--accent-lavender-ink);
  }
  .points li:nth-child(4) .icon {
    background: var(--accent-sky-fill);
    color: var(--accent-sky-ink);
  }
  .icon {
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    border-radius: var(--radius-md);
    margin-bottom: var(--space-md);
  }
  .points h2 {
    font-size: var(--text-lg);
    margin-bottom: var(--space-xs);
  }
  .points p {
    color: var(--ink-soft);
  }
</style>
