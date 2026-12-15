<!-- This device has no chat key yet: unlock with the recovery passphrase, which decrypts the stored backup locally. -->
<script lang="ts">
  import Banner from '../../ui/Banner.svelte';
  import Button from '../../ui/Button.svelte';
  import Icon from '../../icons/Icon.svelte';
  import ProgressBar from '../../ui/ProgressBar.svelte';
  import TextField from '../../ui/TextField.svelte';

  interface Props {
    /** False when the account has no stored backup, so there is nothing a passphrase can unlock. */
    hasBackup?: boolean;
    unlocking?: boolean;
    /** Key derivation progress, 0 to 1, while unlocking or setting up again. */
    progress?: number | null;
    error?: string | null;
    onunlock: (passphrase: string) => void;
    /** Starts over with a new key and passphrase. Earlier messages stay unreadable. */
    onreset?: (passphrase: string) => void;
    /** Says what is wrong with a new passphrase, before any work is done. */
    checkPassphrase?: (passphrase: string) => { ok: boolean; message: string };
  }

  let { hasBackup = true, unlocking = false, progress = null, error = null, onunlock, onreset, checkPassphrase }: Props = $props();
  let passphrase = $state('');
  // svelte-ignore state_referenced_locally
  let resetting = $state(!hasBackup);
  let next = $state('');
  let confirm = $state('');
  const strength = $derived(next && checkPassphrase ? checkPassphrase(next) : null);
  const mismatch = $derived(confirm.length > 0 && confirm !== next);
  const canReset = $derived(!!next && next === confirm && (strength?.ok ?? true));
</script>

<div class="locked">
  <span class="icon"><Icon name="key" size={32} /></span>
  {#if !resetting}
    <h1>Unlock your chats</h1>
    <p>Your chats are end-to-end encrypted. To read them on this device, enter the recovery passphrase you chose when you set up chat. It's checked here, on your device.</p>
    <form
      class="stack"
      onsubmit={(e) => {
        e.preventDefault();
        if (passphrase) onunlock(passphrase);
      }}
    >
      <TextField label="Recovery passphrase" type="password" bind:value={passphrase} autocomplete="current-password" {error} />
      {#if unlocking && progress !== null}<ProgressBar value={progress} label="Unlocking" />{/if}
      <Button type="submit" variant="primary" full loading={unlocking} disabled={!passphrase}>Unlock</Button>
    </form>
    <Banner tone="info" title="Forgot it?">
      Nobody can recover it, not even the people who run this app. You can set up chat again with a new passphrase, but earlier messages will stay unreadable.
      {#snippet action()}{#if onreset}<Button size="sm" variant="secondary" onclick={() => (resetting = true)}>Set up again</Button>{/if}{/snippet}
    </Banner>
  {:else}
    <h1>Set up encrypted chat again</h1>
    {#if !hasBackup}
      <p>Your account has a chat key, but no backup of it was saved, so this device can't get it back. Set up chat again with a new recovery passphrase.</p>
    {/if}
    <Banner tone="warning" title="Earlier messages stay unreadable">
      A new key can't open what was sent to the old one. People in your chats will see that your key changed.
    </Banner>
    <form
      class="stack"
      onsubmit={(e) => {
        e.preventDefault();
        if (canReset && onreset) onreset(next);
      }}
    >
      <TextField label="New recovery passphrase" type="password" bind:value={next} autocomplete="new-password" hint={strength && !strength.ok ? undefined : 'Use a few words only you would think of.'} error={strength && !strength.ok ? strength.message : null} />
      <TextField label="Type it again" type="password" bind:value={confirm} autocomplete="new-password" error={mismatch ? "The two passphrases don't match." : error} />
      {#if unlocking && progress !== null}<ProgressBar value={progress} label="Setting up" />{/if}
      <Button type="submit" variant="primary" full loading={unlocking} disabled={!canReset}>Set up chat again</Button>
      {#if hasBackup}<Button variant="ghost" full onclick={() => (resetting = false)}>Back to unlock</Button>{/if}
    </form>
  {/if}
</div>

<style>
  .locked {
    max-width: 480px;
    margin: var(--space-xl) auto;
    display: flex;
    flex-direction: column;
    gap: var(--space-lg);
  }
  .icon {
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
    border-radius: var(--radius-lg);
    background: var(--accent-lavender-fill);
    color: var(--accent-lavender-ink);
  }
  h1 {
    font-size: var(--text-xxl);
  }
</style>
