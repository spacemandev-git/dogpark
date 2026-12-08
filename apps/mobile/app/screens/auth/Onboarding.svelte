<!--
  First run after creating an account: a display name (the only thing required), an offer to share
  the phone's location (some groups only let nearby people post; it can be skipped and shared later),
  and the recovery passphrase for encrypted chats.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import { LIMITS, type LatLng } from '@dogpark/shared';
  import { LOCATION_DENIED, LOCATION_UNAVAILABLE } from '../../ui/location.ts';
  import Screen from '../../ui/Screen.svelte';
  import Button from '../../ui/Button.svelte';
  import Field from '../../ui/Field.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Icon from '../../ui/Icon.svelte';
  import ProgressBar from '../../ui/ProgressBar.svelte';

  let {
    initialName = '',
    needsProfile = true,
    onprofile,
    onlocate,
    onopensettings,
    onpassphrase,
    onlater,
  }: {
    initialName?: string;
    /** False when only the encrypted-chat step is left (the app was reopened after the profile step). */
    needsProfile?: boolean;
    onprofile: (input: { displayName: string; location?: LatLng }) => Promise<void>;
    /** Where the phone is (the system asks first), or why not. Nothing is recorded until `onprofile`. */
    onlocate: () => Promise<LatLng | 'denied' | 'unavailable'>;
    onopensettings: () => void;
    onpassphrase: (passphrase: string, onProgress: (fraction: number) => void) => Promise<void>;
    onlater: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally -- only the starting value is wanted.
  let step = $state<1 | 2 | 3>(needsProfile ? 1 : 3);
  /** Key derivation takes seconds on a phone; null when not running. */
  let deriving = $state<number | null>(null);
  // svelte-ignore state_referenced_locally -- only the starting value is wanted.
  let name = $state(initialName);
  /** Why the location could not be read, when it could not. */
  let locationProblem = $state<'denied' | 'unavailable' | null>(null);
  let pass = $state('');
  let pass2 = $state('');
  let busy = $state(false);
  let error = $state('');

  const passStrong = $derived(pass.trim().split(/\s+/).length >= 4 || pass.length >= 16);
  const passMatch = $derived(pass.length > 0 && pass === pass2);

  async function saveProfile(location?: LatLng) {
    error = '';
    busy = true;
    try {
      await onprofile(location ? { displayName: name.trim(), location } : { displayName: name.trim() });
      step = 3;
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not save. Try again.';
    } finally {
      busy = false;
    }
  }

  async function shareAndSave() {
    error = '';
    locationProblem = null;
    busy = true;
    let found: LatLng | 'denied' | 'unavailable';
    try {
      found = await onlocate();
    } catch {
      found = 'unavailable';
    } finally {
      busy = false;
    }
    if (typeof found === 'string') {
      locationProblem = found;
      return;
    }
    await saveProfile(found);
  }

  async function savePassphrase() {
    error = '';
    busy = true;
    deriving = 0;
    try {
      await onpassphrase(pass, (f) => (deriving = f));
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not set up encrypted chat. Try again.';
    } finally {
      busy = false;
      deriving = null;
    }
  }
</script>

<Screen title="Welcome" subtitle={`Step ${step} of 3`} lead={step > 1 && step < 3 ? 'back' : 'none'} onlead={() => ((step = (step - 1) as 1 | 2), (error = ''))}>
  <scrollView>
    <stackLayout padding={24}>
      <ProgressBar value={step / 3} label={`Step ${step} of 3`} marginBottom={24} />

      {#if step === 1}
        <label text="What should people call you?" class="h2 ink" textWrap={true} accessibilityRole={AccessibilityRole.Header} />
        <label text="This is the name people see on your posts and messages. You can change it later." class="soft" textWrap={true} marginTop={6} />
        <Field label="Display name" bind:value={name} hint="Maya Okafor" maxLength={LIMITS.displayNameMax} autocapitalize="words" returnKey="next" onreturn={() => name.trim() && (step = 2)} marginTop={24} />
        <Button text="Next" marginTop={24} disabled={!name.trim() || name.length > LIMITS.displayNameMax} ontap={() => (step = 2)} />
      {:else if step === 2}
        <gridLayout width={64} height={64} borderRadius={20} class="tint" horizontalAlignment="left">
          <Icon name="place" size={32} class="tint-ink" />
        </gridLayout>
        <label text="Share your location?" class="h2 ink" textWrap={true} marginTop={16} accessibilityRole={AccessibilityRole.Header} />
        <label text="Some groups only let people who are nearby post. Dog Park checks your location against those groups' areas, and nothing else." class="soft" textWrap={true} marginTop={6} />
        <label text="It is kept to about 100 metres and never shown to anyone, group admins included. If you allow it, Dog Park refreshes it when you open the app. You can skip this and share it later from Settings or from a group that asks." class="soft" textWrap={true} marginTop={8} />
        {#if locationProblem}
          <InlineError kind="warn" text={locationProblem === 'denied' ? LOCATION_DENIED : LOCATION_UNAVAILABLE} marginTop={16} />
          {#if locationProblem === 'denied'}
            <Button text="Open phone settings" variant="soft" marginTop={12} ontap={onopensettings} />
          {/if}
        {/if}
        <Button text={locationProblem ? 'Try again' : 'Share my location'} marginTop={24} busy={busy} ontap={shareAndSave} />
        <Button text={locationProblem ? 'Continue without it' : 'Not now'} variant="ghost" marginTop={8} disabled={busy} hint="You can share your location later from Settings" ontap={() => saveProfile()} />
      {:else}
        <gridLayout width={64} height={64} borderRadius={20} class="tint" horizontalAlignment="left">
          <Icon name="lock" size={32} class="tint-ink" />
        </gridLayout>
        <label text="Protect your private chats" class="h2 ink" textWrap={true} marginTop={16} accessibilityRole={AccessibilityRole.Header} />
        <label text="Chats are end-to-end encrypted: only the people in a chat can read it, not even Dog Park. The key lives on this phone." class="soft" textWrap={true} marginTop={6} />
        <label text="Choose a recovery passphrase. You will need it to read your chats on a new phone. If you lose it, nobody can recover those chats for you." class="soft" textWrap={true} marginTop={8} />
        <Field label="Recovery passphrase" bind:value={pass} secure={true} autocapitalize="none" autocorrect={false} help="Use four or more words, like a short sentence only you would think of." error={pass && !passStrong ? 'Use at least four words or sixteen characters.' : ''} marginTop={20} />
        <Field label="Type it again" bind:value={pass2} secure={true} autocapitalize="none" autocorrect={false} error={pass2 && !passMatch ? 'The two passphrases do not match.' : ''} marginTop={12} />
        <Button text="Set up encrypted chat" marginTop={24} busy={busy} disabled={!passStrong || !passMatch} ontap={savePassphrase} />
        {#if deriving !== null}
          <ProgressBar value={deriving} label="Protecting your key" marginTop={12} />
          <label text="Protecting your key with your passphrase. This takes a few seconds." class="caption soft" textWrap={true} marginTop={6} />
        {/if}
        <Button text="Do this later" variant="ghost" marginTop={8} disabled={busy} hint="You can set it up from Settings or the Chats tab" ontap={onlater} />
      {/if}
      {#if error}<InlineError text={error} marginTop={16} />{/if}
    </stackLayout>
  </scrollView>
</Screen>
