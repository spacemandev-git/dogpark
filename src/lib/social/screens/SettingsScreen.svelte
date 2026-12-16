<!--
  Settings: a link to the member's profile (one profile for the whole site: name, bio and picture
  are edited at the platform's /account), the last location groups with an area check (whether it is
  shared and when it was updated, never the coordinates), installing the app, push notifications
  on this device, encrypted chat (change passphrase, what's protected), theme, sign out, sign
  out of every device, and who provides the service (its terms, privacy notice and help), when
  anyone does: a self-hosted server has no such part. On a community's own domain the parts about
  the whole account (location, notifications, chat, every device) are at the community's address on
  the platform, and one line says so.
-->
<script lang="ts">
  import { accountUrl, communityName } from '../community.svelte.ts';
  import { PLATFORM_NAME } from '../site.ts';
  import Banner from '../ui/Banner.svelte';
  import Button from '../ui/Button.svelte';
  import Checkbox from '../ui/Checkbox.svelte';
  import Modal from '../ui/Modal.svelte';
  import ProgressBar from '../ui/ProgressBar.svelte';
  import RadioGroup from '../ui/RadioGroup.svelte';
  import TextField from '../ui/TextField.svelte';
  import Toggle from '../ui/Toggle.svelte';
  import Elsewhere from '../components/Elsewhere.svelte';
  import PageHeader from '../components/PageHeader.svelte';
  import { profilePath } from '../paths.ts';
  import type { InstallState } from '../data/pwa.svelte.ts';
  import type { ThemeChoice } from '../theme/preference.svelte.ts';
  import { afterSend } from '../send.ts';
  import { timeAgo } from '../format.ts';
  import type { ChatKeyState, SendResult, Viewer } from '../types.ts';

  /**
   * `unavailable`: this server has no web push key configured. `install`: iPhone or iPad
   * Safari, which delivers push only to a site added to the Home Screen.
   */
  type PushState = 'unsupported' | 'unavailable' | 'install' | 'denied' | 'off' | 'on';

  /** Who provides the hosted service, and where its terms, privacy notice and help are. */
  interface About {
    operatorName: string;
    operatorUrl: string;
    termsUrl: string;
    privacyUrl: string;
    /** An email address. */
    support: string;
  }

  interface Props {
    viewer: Viewer;
    /** Which location action is under way. */
    locationBusy?: 'update' | 'forget' | null;
    /** Why the last location action did not work. */
    locationError?: string | null;
    now?: number;
    push: PushState;
    /** Whether and how this browser installs the community as an app. */
    install?: InstallState;
    keyState: ChatKeyState;
    theme: ThemeChoice;
    passphraseError?: string | null;
    /** Key derivation progress, 0 to 1, while the passphrase changes. */
    passphraseProgress?: number | null;
    pushBusy?: boolean;
    signingOut?: boolean;
    /** Says what is wrong with a new passphrase; without it a simple length rule applies. */
    checkPassphrase?: (passphrase: string) => { ok: boolean; message: string };
    /** Asks the browser where it is (it may prompt) and saves it. */
    onupdatelocation: () => void;
    onforgetlocation: () => void;
    onpush: (on: boolean) => void;
    /** Shows the browser's install dialog; only offered when `install` is `available`. */
    oninstall?: () => void;
    /** Answers false (or a promise of false) when the change failed, which keeps the dialog open. */
    onchangepassphrase: (current: string, next: string) => SendResult;
    ontheme: (choice: ThemeChoice) => void;
    /** `forgetChatKey` also removes the chat key from this browser, for a shared computer. */
    onsignout: (options: { forgetChatKey: boolean }) => void;
    /** Ends every session of this account, this browser's included. */
    onsignouteverywhere?: (options: { forgetChatKey: boolean }) => void;
    signingOutEverywhere?: boolean;
    /** Why signing out everywhere failed; the person is still signed in. */
    signOutEverywhereError?: string | null;
    /** Null on a self-hosted server, which shows no "About" part. */
    about?: About | null;
    /** On a community's own domain: only what belongs to this community is here. */
    ownDomain?: boolean;
  }

  let {
    viewer,
    locationBusy = null,
    locationError = null,
    now,
    push,
    install = 'unavailable',
    keyState,
    theme,
    passphraseError = null,
    passphraseProgress = null,
    pushBusy = false,
    signingOut = false,
    checkPassphrase,
    onupdatelocation,
    onforgetlocation,
    onpush,
    oninstall,
    onchangepassphrase,
    ontheme,
    onsignout,
    onsignouteverywhere,
    signingOutEverywhere = false,
    signOutEverywhereError = null,
    about = null,
    ownDomain = false,
  }: Props = $props();
  const name = $derived(communityName());

  // svelte-ignore state_referenced_locally
  const u = viewer.user;
  let passOpen = $state(false);
  let signOutOpen = $state(false);
  let forgetChatKey = $state(true);
  // An error comes back while the dialog is open; one passed in from the start shows it open.
  // svelte-ignore state_referenced_locally
  let everywhereOpen = $state(!!signOutEverywhereError || signingOutEverywhere);
  let everywhereForget = $state(true);
  let current = $state('');
  let next = $state('');
  let confirm = $state('');
  const nextCheck = $derived(checkPassphrase ? checkPassphrase(next) : { ok: next.length >= 16 || (next.trim().split(/\s+/).length >= 4 && next.length >= 12), message: 'Use at least 16 characters, or four or more words.' });
  const nextOk = $derived(nextCheck.ok);
  // svelte-ignore state_referenced_locally
  let themeChoice = $state<ThemeChoice>(theme);
</script>

<PageHeader title="Settings" />

<div class="stack sections">
  <section class="card stack" aria-labelledby="set-profile">
    <h2 id="set-profile" class="section-title">Profile</h2>
    <p class="muted small">Signed in as @{u.handle} · <a href={profilePath(u.handle)}>See how others see you here</a></p>
    <p class="small">Your name, bio and picture are the same in every community you use, and you change them on your profile page.</p>
    <div><Button variant="primary" href={accountUrl()} icon="edit">Edit your profile</Button></div>
  </section>

  {#if ownDomain}
    <Elsewhere what="Your location, notifications, encrypted chat and signing out of all devices" path="/settings" />
  {:else}
    <section class="card stack" aria-labelledby="set-location">
      <h2 id="set-location" class="section-title">Location</h2>
      <p class="small muted">
        Some groups only let people nearby post, comment or chat. {name} checks your last location against those groups’ areas and for
        nothing else. It’s rounded to about 100 meters and never shown to anyone. When this browser allows it, {name} updates it by
        itself each time you open the community, unless you choose “Forget my location”, which stops that until you share it again.
      </p>
      <p class="status" role="status">
        {#if viewer.location}
          <span class="dot on" aria-hidden="true"></span> Shared · last updated {timeAgo(viewer.location.at, now)}
        {:else}
          <span class="dot" aria-hidden="true"></span> Not shared. Groups with an area treat you as outside it.
        {/if}
      </p>
      {#if locationError}<Banner tone="warning">{locationError}</Banner>{/if}
      <div class="row wrap">
        <Button icon="pin" variant={viewer.location ? 'secondary' : 'primary'} loading={locationBusy === 'update'} disabled={!!locationBusy} onclick={onupdatelocation}>
          {viewer.location ? 'Update now' : 'Share my location'}
        </Button>
        {#if viewer.location}
          <Button variant="ghost" icon="trash" loading={locationBusy === 'forget'} disabled={!!locationBusy} onclick={onforgetlocation}>Forget my location</Button>
        {/if}
      </div>
    </section>

    {#if install === 'available' || install === 'ios'}
      <section class="card stack" aria-labelledby="set-install">
        <h2 id="set-install" class="section-title">Install {name}</h2>
        {#if install === 'available'}
          <p class="small">Add {name} to this device. It opens in its own window, with its own icon, and can show notifications.</p>
          <div><Button variant="primary" icon="download" onclick={oninstall}>Install app</Button></div>
        {:else}
          <p class="small">Add {name} to your Home Screen to use it like an app and to get notifications on this iPhone or iPad:</p>
          <ol class="small steps">
            <li>Tap the Share button in Safari’s toolbar.</li>
            <li>Choose <strong>Add to Home Screen</strong>, then <strong>Add</strong>.</li>
            <li>Open {name} from your Home Screen and turn on notifications below.</li>
          </ol>
        {/if}
      </section>
    {/if}

    <section class="card stack" aria-labelledby="set-push">
      <h2 id="set-push" class="section-title">Notifications</h2>
      {#if push === 'install'}
        <p class="muted">On iPhone and iPad, notifications come only to the installed app. Add {name} to your Home Screen (see above), open it from there, and turn them on here.</p>
      {:else if push === 'unsupported'}
        <p class="muted">This browser can't receive push notifications. You'll still see them in Notifications.</p>
      {:else if push === 'unavailable'}
        <p class="muted">Push notifications aren't turned on for {name} yet. You'll still see everything in Notifications.</p>
      {:else if push === 'denied'}
        <Banner tone="warning" title="Notifications are blocked">Allow notifications for this site in your browser's settings, then come back here.</Banner>
      {:else}
        <Toggle label="Push notifications on this device" description="Mentions, replies, invites, event updates and new chat messages. Chat previews never include message text." checked={push === 'on'} disabled={pushBusy} onchange={onpush} />
      {/if}
      <p class="small muted">Each group, chat and event has its own notification settings: open a group's member menu, a chat's People page or an event to choose what it tells you about.</p>
    </section>

    <section class="card stack" aria-labelledby="set-chat">
      <h2 id="set-chat" class="section-title">Encrypted chat</h2>
      {#if keyState === 'notSetUp'}
        <p>Encrypted chat isn't set up yet.</p>
        <div><Button variant="primary" href="/onboarding?step=chat">Set up encrypted chat</Button></div>
      {:else}
        <p class="small">
          Your chats are end-to-end encrypted. Your recovery passphrase unlocks them on a new device. We keep a copy of your key that only that passphrase opens.
        </p>
        {#if keyState === 'locked'}<Banner tone="info">This device is locked. <a href="/chats/unlock">Unlock it</a> to read chats here.</Banner>{/if}
        <div class="row">
          <Button icon="key" onclick={() => (passOpen = true)} disabled={keyState !== 'ready'}>Change passphrase</Button>
          <Button variant="ghost" href="/chats" icon="shield">Safety numbers are in each chat</Button>
        </div>
      {/if}
    </section>
  {/if}

  <section class="card stack" aria-labelledby="set-theme">
    <h2 id="set-theme" class="section-title">Appearance</h2>
    <RadioGroup
      legend="Theme"
      columns={3}
      bind:value={themeChoice}
      onchange={ontheme}
      options={[
        { value: 'system', label: 'Match system', icon: 'monitor' },
        { value: 'light', label: 'Light', icon: 'sun' },
        { value: 'dark', label: 'Dark', icon: 'moon' },
      ]}
    />
  </section>

  <section class="card stack" aria-labelledby="set-account">
    <h2 id="set-account" class="section-title">Account</h2>
    <p class="small muted">Signing out ends your session with {name} in this browser.</p>
    <div><Button variant="danger" icon="signOut" loading={signingOut} onclick={() => (keyState === 'ready' ? (signOutOpen = true) : onsignout({ forgetChatKey: false }))}>Sign out</Button></div>
    {#if onsignouteverywhere && !ownDomain}
      <p class="small muted">Lost a phone, or signed in somewhere you shouldn't have stayed? You can sign out of every browser and phone at once.</p>
      <div><Button variant="secondary" icon="signOut" onclick={() => (everywhereOpen = true)}>Sign out of all devices</Button></div>
    {/if}
  </section>

  {#if about}
    <section class="about stack" aria-labelledby="set-about">
      <h2 id="set-about" class="section-title">About</h2>
      <p class="small muted">{name} is on {PLATFORM_NAME}, provided by <a href={about.operatorUrl}>{about.operatorName}</a>.</p>
      <ul class="links">
        <li><a href={about.termsUrl}>Terms</a></li>
        <li><a href={about.privacyUrl}>Privacy</a></li>
        <li><a href="mailto:{about.support}">Help</a></li>
      </ul>
    </section>
  {/if}
</div>

<Modal bind:open={signOutOpen} title="Sign out?" size="sm">
  <Checkbox
    label="Remove my chat key from this browser"
    description="Do this on a computer other people use. You'll need your recovery passphrase to read chats here again."
    bind:checked={forgetChatKey}
  />
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (signOutOpen = false)}>Cancel</Button>
    <Button variant="danger" icon="signOut" loading={signingOut} onclick={() => onsignout({ forgetChatKey })}>Sign out</Button>
  {/snippet}
</Modal>

<Modal
  bind:open={everywhereOpen}
  title="Sign out of all devices?"
  description="This ends every session of your account: on every browser and phone, this one included. Other devices stop receiving notifications until you sign in on them again."
  size="sm"
>
  <div class="stack">
    <p class="small">
      Your chats stay encrypted. A device that kept its chat key can read them again after you sign in there; anywhere else, your recovery passphrase
      unlocks them.
    </p>
    {#if keyState === 'ready'}
      <Checkbox
        label="Remove my chat key from this browser"
        description="Do this on a computer other people use. You'll need your recovery passphrase to read chats here again."
        bind:checked={everywhereForget}
      />
    {/if}
    {#if signOutEverywhereError}<Banner tone="danger" title="You're still signed in">{signOutEverywhereError}</Banner>{/if}
  </div>
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (everywhereOpen = false)}>Cancel</Button>
    <Button variant="danger" icon="signOut" loading={signingOutEverywhere} onclick={() => onsignouteverywhere?.({ forgetChatKey: keyState === 'ready' && everywhereForget })}>Sign out everywhere</Button>
  {/snippet}
</Modal>

<Modal bind:open={passOpen} title="Change recovery passphrase" description="Your key is re-encrypted with the new passphrase on this device. Your chats stay as they are.">
  <form
    id="pass-form"
    class="stack"
    onsubmit={(e) => {
      e.preventDefault();
      if (current && nextOk && next === confirm)
        afterSend(onchangepassphrase(current, next), () => {
          passOpen = false;
          current = next = confirm = '';
        });
    }}
  >
    <TextField label="Current passphrase" type="password" bind:value={current} autocomplete="current-password" error={passphraseError} />
    <TextField label="New passphrase" type="password" bind:value={next} autocomplete="new-password" error={next && !nextOk ? nextCheck.message : null} />
    <TextField label="Type the new one again" type="password" bind:value={confirm} autocomplete="new-password" error={confirm && confirm !== next ? 'The two don’t match.' : null} />
    {#if passphraseProgress !== null}<ProgressBar value={passphraseProgress} label="Re-encrypting your key" />{/if}
  </form>
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (passOpen = false)}>Cancel</Button>
    <Button variant="primary" type="submit" form="pass-form" loading={passphraseProgress !== null} disabled={!current || !nextOk || next !== confirm}>Change passphrase</Button>
  {/snippet}
</Modal>

<style>
  .steps {
    margin: 0;
    padding-left: var(--space-lg);
    display: grid;
    gap: var(--space-xs);
  }
  .card {
    padding: var(--space-xl);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .status {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    font-weight: var(--weight-bold);
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex: none;
    background: var(--ink-faint);
  }
  .dot.on {
    background: var(--success);
  }
  .wrap {
    flex-wrap: wrap;
  }
  .about {
    padding: 0 var(--space-xl);
  }
  .links {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0 var(--space-lg);
  }
  .links a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
  }
</style>
