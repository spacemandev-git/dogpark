<!--
  First run in the social space: who they appear as (the name on their profile, which is
  changed at the platform's /account, not here) and, if they want, their location for groups that only let nearby
  people post; then setting up encrypted chat with a recovery passphrase. The passphrase step can
  be put off; chats stay locked until it is done.
-->
<script lang="ts">
  import { accountUrl, communityName } from '../community.svelte.ts';
  import type { LatLng } from '@dogpark/shared';
  import Banner from '../ui/Banner.svelte';
  import Button from '../ui/Button.svelte';
  import Checkbox from '../ui/Checkbox.svelte';
  import ProgressBar from '../ui/ProgressBar.svelte';
  import TextField from '../ui/TextField.svelte';
  import Avatar from '../ui/Avatar.svelte';
  import Icon from '../icons/Icon.svelte';
  import { locationProblem, useLocation } from '../location.ts';

  interface Props {
    step: 'profile' | 'chat';
    /** The member's name on their profile. */
    name: string;
    /** Their profile picture, if they have one. */
    avatarUrl?: string;
    handle: string;
    saving?: boolean;
    error?: string | null;
    /** `location` is there only when the person chose to share it. */
    onprofile: (profile: { location?: LatLng }) => void;
    onpassphrase: (passphrase: string) => void;
    onskipchat: () => void;
    /** 0 to 1 while the chat key is being locked with the passphrase, which takes a few seconds. */
    progress?: number | null;
    /** The passphrase strength rule; without it, a length check stands in. */
    checkPassphrase?: (passphrase: string) => { ok: boolean; message: string };
  }

  let { step, name, avatarUrl = '', handle, saving = false, error = null, onprofile, onpassphrase, onskipchat, progress = null, checkPassphrase }: Props = $props();

  // Optional: found now, saved when they continue. Nothing is sent until the person presses Continue.
  const kit = useLocation();
  let location = $state<LatLng | null>(null);
  let locating = $state(false);
  let locationError = $state<string | null>(null);

  async function findLocation() {
    if (!kit) return;
    locating = true;
    locationError = null;
    try {
      const result = await kit.here();
      if (typeof result === 'string') locationError = locationProblem(result);
      else location = result;
    } finally {
      locating = false;
    }
  }

  let passphrase = $state('');
  let confirm = $state('');
  let understood = $state(false);
  let chatSubmitted = $state(false);
  const words = $derived(passphrase.trim().split(/\s+/).filter(Boolean).length);
  const strength = $derived(checkPassphrase ? checkPassphrase(passphrase) : { ok: passphrase.length >= 16 || (words >= 4 && passphrase.length >= 12), message: 'Use at least 16 characters, or four or more words.' });
  const strongEnough = $derived(strength.ok);
  const passError = $derived(chatSubmitted && !strongEnough ? strength.message : null);
  const confirmError = $derived(chatSubmitted && confirm !== passphrase ? 'The two passphrases don’t match.' : null);
</script>

<main id="main" class="onboarding">
  <ol class="steps" aria-label="Setup steps">
    <li class={{ current: step === 'profile', done: step === 'chat' }} aria-current={step === 'profile' ? 'step' : undefined}>
      <span class="num">{#if step === 'chat'}<Icon name="check" size={16} />{:else}1{/if}</span> About you
    </li>
    <li class={{ current: step === 'chat' }} aria-current={step === 'chat' ? 'step' : undefined}><span class="num">2</span> Encrypted chat</li>
  </ol>

  {#if step === 'profile'}
    <form
      class="card stack"
      novalidate
      onsubmit={(e) => {
        e.preventDefault();
        onprofile(location ? { location } : {});
      }}
    >
      <h1>Welcome to the community</h1>
      <p class="muted">You're signed in as <strong>@{handle}</strong>. One quick thing before you start.</p>
      <section class="who" aria-labelledby="ob-name">
        <Avatar {name} seed={handle} src={avatarUrl} size={48} />
        <div>
          <h2 id="ob-name" class="section-title">You’ll appear as {name || `@${handle}`}</h2>
          <p class="small muted">On your posts and in chats. <a href={accountUrl()}>Change your name or picture on your account</a>.</p>
        </div>
      </section>
      {#if kit}
        <section class="locate stack" aria-labelledby="ob-location" style:--gap="var(--space-sm)">
          <h2 id="ob-location" class="section-title">Your location <span class="optional">Optional</span></h2>
          <p class="small">
            Some groups only let people nearby post. Sharing your location lets {communityName()} check that for you. It’s rounded to about 100
            meters, never shown to anyone, and you can update or forget it in Settings. You can skip this and share it later, when a
            group asks.
          </p>
          {#if location}
            <p class="found" role="status"><Icon name="checkCircle" size={18} /> Got it. Your location is saved when you continue.</p>
            <div><Button size="sm" variant="ghost" onclick={() => (location = null)}>Don’t share it</Button></div>
          {:else}
            <div><Button size="sm" variant="soft" icon="pin" loading={locating} onclick={findLocation}>Share my location</Button></div>
          {/if}
          {#if locationError}<p class="small problem" role="alert">{locationError}</p>{/if}
        </section>
      {/if}
      {#if error}<Banner tone="danger">{error}</Banner>{/if}
      <Button variant="primary" type="submit" full loading={saving}>Continue</Button>
    </form>
  {:else}
    <form
      class="card stack"
      onsubmit={(e) => {
        e.preventDefault();
        chatSubmitted = true;
        if (strongEnough && confirm === passphrase && understood) onpassphrase(passphrase);
      }}
    >
      <span class="lock"><Icon name="lock" size={28} /></span>
      <h1>Set up encrypted chat</h1>
      <p>
        Your one-to-one and group chats are end-to-end encrypted: only the people in a chat can read it. Not the people who run {communityName()}, and not the server your account is on.
      </p>
      <p>
        The key that unlocks your chats lives on this device. A <strong>recovery passphrase</strong> lets you unlock them on a new phone
        or computer. We store a copy of your key locked with this passphrase, and we can't open it.
      </p>
      <Banner tone="warning" title="Write it down somewhere safe">
        If you forget this passphrase and lose this device, nobody can recover your chats. Not even us.
      </Banner>
      <TextField label="Recovery passphrase" type="password" bind:value={passphrase} autocomplete="new-password" error={passError} hint="Four or more random words are easy to remember and hard to guess." />
      <TextField label="Type it again" type="password" bind:value={confirm} autocomplete="new-password" error={confirmError} />
      <Checkbox label="I understand my chats can't be recovered without this passphrase" bind:checked={understood} />
      {#if error}<Banner tone="danger">{error}</Banner>{/if}
      {#if saving && progress !== null}
        <div class="stack" style:--gap="var(--space-sm)" aria-live="polite">
          <ProgressBar value={progress} label="Locking your chat key" />
          <p class="small muted">Locking your key with the passphrase. This takes a few seconds on purpose, so guessing it is slow too.</p>
        </div>
      {/if}
      <Button variant="primary" type="submit" full loading={saving} disabled={!understood}>Turn on encrypted chat</Button>
      <Button variant="ghost" full onclick={onskipchat}>Do this later</Button>
      <p class="small muted">Until you do, you can use groups and events, but not chats.</p>
    </form>
  {/if}
</main>

<style>
  .who {
    display: flex;
    align-items: center;
    gap: var(--space-md);
  }
  .locate {
    padding: var(--space-lg);
    border-radius: var(--radius-md);
    background: var(--surface-alt);
  }
  .optional {
    margin-left: var(--space-xs);
    font-size: var(--text-sm);
    font-weight: var(--weight-regular);
    color: var(--ink-soft);
  }
  .found {
    display: flex;
    gap: var(--space-xs);
    align-items: center;
    font-weight: var(--weight-bold);
    color: var(--success);
  }
  .problem {
    color: var(--danger);
  }
  .onboarding {
    max-width: 520px;
    margin: 0 auto;
    padding: var(--space-xl) var(--space-lg) var(--space-xxxl);
    display: flex;
    flex-direction: column;
    gap: var(--space-xl);
  }
  .steps {
    display: flex;
    gap: var(--space-lg);
    list-style: none;
    padding: 0;
    margin: 0;
    font-weight: var(--weight-bold);
    color: var(--ink-soft);
    flex-wrap: wrap;
  }
  .steps li {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
  }
  .steps .current {
    color: var(--ink);
  }
  .num {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: var(--surface-alt);
    font-size: var(--text-sm);
  }
  .current .num,
  .done .num {
    background: var(--primary);
    color: var(--primary-ink);
  }
  .card {
    padding: var(--space-xl);
    border-radius: var(--radius-xl);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  h1 {
    font-size: var(--text-xxl);
  }
  .lock {
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    border-radius: var(--radius-md);
    background: var(--accent-lavender-fill);
    color: var(--accent-lavender-ink);
  }
</style>
