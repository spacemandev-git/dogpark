<!--
  Settings: profile, location, push notifications, encrypted chat, theme, and signing out.
  In debug builds it also links to the screen-state preview.
-->
<script lang="ts">
  import { LIMITS } from '@dogpark/shared';
  import type { ShareLocationResult } from '@dogpark/client-core';
  import type { PushPermission, SettingsData, Source, ThemePreference } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Section from '../../ui/Section.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import Field from '../../ui/Field.svelte';
  import Button from '../../ui/Button.svelte';
  import Chip from '../../ui/Chip.svelte';
  import ListRow from '../../ui/ListRow.svelte';
  import { choose, confirm } from '../../ui/dialogs.ts';
  import InlineError from '../../ui/InlineError.svelte';
  import { toast, toastError } from '../../ui/toast.ts';
  import { agoPhrase } from '../../lib/format.ts';
  import { explainLocationFailure } from '../../ui/location.ts';

  let {
    source,
    onretry,
    onsaveprofile,
    onchangeavatar,
    onsharelocation,
    onforgetlocation,
    onopensettings,
    onpush,
    onsetupe2ee,
    onunlocke2ee,
    ontheme,
    onsignout,
    onsignouteverywhere,
  }: {
    source: Source<SettingsData>;
    onretry: () => void;
    onsaveprofile: (input: { displayName: string; bio: string }) => Promise<void>;
    onchangeavatar: () => Promise<void>;
    onsharelocation: () => Promise<ShareLocationResult>;
    onforgetlocation: () => Promise<void>;
    onopensettings: () => void;
    onpush: () => Promise<PushPermission>;
    onsetupe2ee: () => void;
    onunlocke2ee: () => void;
    ontheme: (t: ThemePreference) => void;
    onsignout: (options?: { forgetChatKey?: boolean }) => Promise<void>;
    onsignouteverywhere: (options?: { forgetChatKey?: boolean }) => Promise<void>;
  } = $props();

  const KEY_CHOICE = 'If someone else uses this phone, remove your chat key from it too. Signing in again then needs your recovery passphrase to read your chats.';

  // With a chat key on this phone, ask whether it should stay; without one there is nothing to choose.
  async function signOut(hasKey: boolean) {
    if (!hasKey) return onsignout().catch(toastError);
    const answer = await choose('Sign out?', KEY_CHOICE, 'Sign out', 'Sign out and remove key');
    if (answer !== 'cancel') await onsignout({ forgetChatKey: answer === 'other' }).catch(toastError);
  }

  async function signOutEverywhere(hasKey: boolean) {
    const everyone = 'Every phone and browser signed in to your account is signed out, this one included.';
    if (!hasKey) {
      if (await confirm('Sign out of all devices?', everyone, 'Sign out everywhere')) await onsignouteverywhere().catch(toastError);
      return;
    }
    const answer = await choose('Sign out of all devices?', `${everyone} ${KEY_CHOICE}`, 'Sign out everywhere', 'Also remove key');
    if (answer !== 'cancel') await onsignouteverywhere({ forgetChatKey: answer === 'other' }).catch(toastError);
  }

  let name = $state<string | null>(null);
  let bio = $state<string | null>(null);
  let savingProfile = $state(false);
  let locating = $state(false);
  let forgetting = $state(false);

  const pushText: Record<PushPermission, string> = {
    granted: 'On. You will be notified about mentions, replies, chats and events.',
    denied: 'Off. Notifications are blocked in your phone settings.',
    undetermined: 'Not set up yet.',
    unavailable: 'Not available in this build of the app.',
  };

  async function saveProfile(s: SettingsData) {
    savingProfile = true;
    try {
      await onsaveprofile({ displayName: (name ?? s.me.displayName).trim(), bio: (bio ?? s.me.bio).trim() });
      toast('Profile saved');
      name = null;
      bio = null;
    } catch (e) {
      toastError(e);
    } finally {
      savingProfile = false;
    }
  }

  async function shareLocation() {
    locating = true;
    try {
      const result = await onsharelocation();
      if (result === 'shared') toast('Location updated');
      else await explainLocationFailure(result, onopensettings);
    } catch (e) {
      toastError(e);
    } finally {
      locating = false;
    }
  }

  async function forgetLocation() {
    // client-core also stops this phone sending it on its own until the person shares it again.
    if (!(await confirm('Forget your location?', 'Groups that only let nearby people post will treat you as outside their area, and this phone stops sending your location by itself, until you share it again.', 'Forget'))) return;
    forgetting = true;
    try {
      await onforgetlocation();
      toast('Location forgotten');
    } catch (e) {
      toastError(e);
    } finally {
      forgetting = false;
    }
  }

  const accessText: Record<SettingsData['locationAccess'], string> = {
    granted: 'Allowed while you use the app. Dog Park refreshes your location when you open it.',
    prompt: 'Dog Park has not asked for your location yet.',
    denied: 'Off for Dog Park in your phone’s settings.',
    unsupported: 'This phone cannot tell Dog Park where it is.',
  };
</script>

<Screen title="Settings">
  <StateView state={$source} skeleton="detail" {onretry}>
    {#snippet ready(s: SettingsData)}
      <scrollView>
        <stackLayout paddingBottom={32}>
          <Section title="Profile">
            <stackLayout class="card" margin="0 16">
              <gridLayout rows="auto" columns="auto, *">
                <Avatar col={0} name={s.me.displayName} id={s.me.did} src={s.me.avatarUrl} size={64} />
                <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
                  <label text={`@${s.me.handle}`} class="soft" />
                  <Button text="Change picture" variant="ghost" size="sm" horizontalAlignment="left" ontap={() => onchangeavatar().catch(toastError)} />
                </stackLayout>
              </gridLayout>
              <Field label="Display name" value={name ?? s.me.displayName} onchange={(v) => (name = v)} maxLength={LIMITS.displayNameMax} autocapitalize="words" marginTop={12} />
              <Field label="About you" value={bio ?? s.me.bio} onchange={(v) => (bio = v)} multiline={true} maxLength={LIMITS.bioMax} hint="A line about you and your dogs" marginTop={12} />
              <Button text="Save profile" variant="soft" marginTop={12} busy={savingProfile} disabled={name === null && bio === null} ontap={() => saveProfile(s)} />
            </stackLayout>
          </Section>

          <Section title="Location" marginTop={16}>
            <stackLayout class="card" margin="0 16">
              <label text={s.location ? 'Shared' : 'Not shared'} class="h3 ink" />
              {#if s.location}
                <label text={s.location.at ? `Last updated ${agoPhrase(s.location.at)}` : 'Last updated a while ago'} class="caption soft" marginTop={2} />
              {/if}
              <label text={accessText[s.locationAccess]} class="caption soft" textWrap={true} marginTop={8} />
              <label text="Some groups only let people who are nearby post, comment or chat in their channels. Your last location is used only to check those groups' areas. It is kept to about 100 metres and never shown to anyone, group admins included." class="caption soft" textWrap={true} marginTop={8} />
              {#if s.locationAccess === 'denied'}
                <Button text="Open phone settings" variant="soft" marginTop={12} ontap={onopensettings} />
              {:else if s.locationAccess !== 'unsupported'}
                <Button text={s.location ? 'Update now' : 'Share my location'} variant="soft" marginTop={12} busy={locating} ontap={shareLocation} />
              {/if}
              {#if s.location}
                <Button text="Forget my location" variant="quiet" marginTop={8} busy={forgetting} ontap={forgetLocation} />
              {/if}
            </stackLayout>
          </Section>

          <Section title="Notifications" marginTop={16}>
            <stackLayout class="card" margin="0 16">
              <label text={pushText[s.push]} class="ink" textWrap={true} />
              {#if s.push === 'undetermined'}
                <Button text="Turn on notifications" variant="soft" marginTop={12} ontap={async () => toast((await onpush()) === 'granted' ? 'Notifications are on' : 'Notifications stay off')} />
              {:else if s.push === 'denied'}
                <label text="To turn them on, open your phone's Settings, find Dog Park and allow notifications." class="caption soft" textWrap={true} marginTop={8} />
              {/if}
            </stackLayout>
          </Section>

          <Section title="Encrypted chat" marginTop={16}>
            <stackLayout class="card" margin="0 16">
              {#if s.e2ee.status === 'ready'}
                <InlineError kind="ok" text="Set up on this phone. Your chats are end-to-end encrypted." />
              {:else if s.e2ee.status === 'locked'}
                <InlineError kind="warn" text={s.e2ee.hasBackup ? 'Your chats are locked on this phone. Enter your recovery passphrase to read them.' : 'This phone does not have your chat key and there is no backup. You can start over with a new key.'} />
                <Button text={s.e2ee.hasBackup ? 'Unlock chats' : 'Start over with a new key'} variant="soft" marginTop={12} ontap={onunlocke2ee} />
              {:else if s.e2ee.status === 'loading'}
                <label text="Checking this phone for your chat key…" class="soft" textWrap={true} />
              {:else}
                <label text="Not set up. Set a recovery passphrase to start chatting privately." class="ink" textWrap={true} />
                <Button text="Set up encrypted chat" variant="soft" marginTop={12} ontap={onsetupe2ee} />
              {/if}
            </stackLayout>
          </Section>

          <Section title="Appearance" marginTop={16}>
            <wrapLayout margin="0 16">
              {#each [['system', 'Match phone'], ['light', 'Light'], ['dark', 'Dark']] as [value, label] (value)}
                <Chip text={label!} on={s.theme === value} marginRight={8} ontap={() => ontheme(value as ThemePreference)} />
              {/each}
            </wrapLayout>
          </Section>

          <Section title="Account" marginTop={16}>
            <stackLayout class="card" margin="0 16" padding={0}>
              <ListRow title="Sign out" icon="logout" danger={true} ontap={() => signOut(s.e2ee.status === 'ready')} />
              <ListRow title="Sign out of all devices" subtitle="If you lost a phone or signed in somewhere you should not have" icon="logout" danger={true} ontap={() => signOutEverywhere(s.e2ee.status === 'ready')} />
            </stackLayout>
          </Section>

          <label text={`Dog Park ${s.appVersion}`} class="caption faint center" marginTop={24} />
        </stackLayout>
      </scrollView>
    {/snippet}
  </StateView>
</Screen>
