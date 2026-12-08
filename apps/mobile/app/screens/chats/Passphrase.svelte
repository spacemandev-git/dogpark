<!--
  Recovery passphrase, as a modal. "setup" creates the chat key and backs it up encrypted with the
  passphrase; "unlock" restores it on a new phone; "reset" starts over with a new key for someone
  who lost the passphrase (earlier chats stay unreadable). Dog Park never sees the passphrase.
  Deriving the key from it takes seconds on a phone, so progress is shown.
-->
<script lang="ts">
  import Screen from '../../ui/Screen.svelte';
  import Field from '../../ui/Field.svelte';
  import Button from '../../ui/Button.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Icon from '../../ui/Icon.svelte';
  import ProgressBar from '../../ui/ProgressBar.svelte';
  import { confirm } from '../../ui/dialogs.ts';

  type Mode = 'setup' | 'unlock' | 'reset';

  let { mode: initialMode, onsubmit, onclose }: {
    mode: Mode;
    onsubmit: (mode: Mode, passphrase: string, onProgress: (fraction: number) => void) => Promise<void>;
    onclose: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally -- the person can switch from unlock to reset here.
  let mode = $state<Mode>(initialMode);
  let pass = $state('');
  let again = $state('');
  let busy = $state(false);
  let progress = $state<number | null>(null);
  let error = $state('');

  const words = $derived(pass.trim().split(/\s+/).filter(Boolean).length);
  const strongEnough = $derived(words >= 4 || pass.length >= 16);
  const canSubmit = $derived(!busy && (mode === 'unlock' ? pass.length > 0 : strongEnough && pass === again));

  async function submit() {
    if (!canSubmit) return;
    error = '';
    busy = true;
    progress = 0;
    try {
      await onsubmit(mode, pass, (f) => (progress = f));
      pass = '';
      again = '';
      onclose();
    } catch (e) {
      error = e instanceof Error ? e.message : 'That did not work.';
    } finally {
      busy = false;
      progress = null;
    }
  }

  async function startOver() {
    const ok = await confirm(
      'Start over with a new key?',
      'Chats from before cannot be read with a new key, on this phone or any other. People you chat with will see that your key changed.',
      'Start over',
    );
    if (!ok) return;
    mode = 'reset';
    pass = '';
    again = '';
    error = '';
  }
</script>

<Screen title={mode === 'unlock' ? 'Unlock chats' : mode === 'reset' ? 'New chat key' : 'Recovery passphrase'} lead="close" onlead={onclose}>
  <scrollView>
    <stackLayout padding="8 16 32 16">
      <Icon name={mode === 'unlock' ? 'lockOpen' : 'key'} size={40} class="brand" horizontalAlignment="center" />
      {#if mode !== 'unlock'}
        {#if mode === 'reset'}
          <label text="This makes a new chat key for your account. Chats from before stay unreadable. Choose a new recovery passphrase for it." class="ink" textWrap={true} marginTop={12} />
        {:else}
          <label text="Your chats are encrypted with a key that lives on this phone. The passphrase protects a backup of that key, so you can read your chats on a new phone." class="ink" textWrap={true} marginTop={12} />
        {/if}
        <label text="Dog Park never sees it and cannot reset it. Write it down somewhere safe." class="ink w-bold" textWrap={true} marginTop={8} />
        <Field label="Passphrase" bind:value={pass} secure={true} autocapitalize="none" autocorrect={false} marginTop={16}
          help={pass && !strongEnough ? 'Use at least four words or sixteen characters.' : 'Four or more random words work well.'} />
        <Field label="Type it again" bind:value={again} secure={true} autocapitalize="none" autocorrect={false} marginTop={12}
          error={again && again !== pass ? 'The two passphrases do not match.' : ''} returnKey="done" onreturn={submit} />
      {:else}
        <label text="Enter the recovery passphrase you chose when you set up encrypted chat." class="ink" textWrap={true} marginTop={12} />
        <Field label="Passphrase" bind:value={pass} secure={true} autocapitalize="none" autocorrect={false} marginTop={16} returnKey="go" onreturn={submit} />
      {/if}
      {#if error}<InlineError text={error} marginTop={12} />{/if}
      <Button text={mode === 'unlock' ? 'Unlock' : mode === 'reset' ? 'Make a new key' : 'Save passphrase'} busy={busy} disabled={!canSubmit} marginTop={16} ontap={submit} />
      {#if progress !== null}
        <ProgressBar value={progress} label="Working on your key" marginTop={12} />
        <label text={mode === 'unlock' ? 'Opening your key backup. This takes a few seconds.' : 'Protecting your key with your passphrase. This takes a few seconds.'} class="caption soft" textWrap={true} marginTop={6} />
      {/if}
      {#if mode === 'unlock' && !busy}
        <Button text="Forgot it? Start over with a new key" variant="ghost" size="sm" marginTop={16} ontap={startOver} />
      {/if}
    </stackLayout>
  </scrollView>
</Screen>
