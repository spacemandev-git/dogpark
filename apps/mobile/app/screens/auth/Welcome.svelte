<!--
  Signed out. New people create an account on Dog Park's own server, which asks for an invite code;
  people who already have an atproto account (Bluesky or any other) sign in with their handle and
  need no code. Both continue in the browser.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import Screen from '../../ui/Screen.svelte';
  import Button from '../../ui/Button.svelte';
  import Field from '../../ui/Field.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Icon from '../../ui/Icon.svelte';

  let {
    oncreate,
    onsignin,
    ondev,
    lastError = null,
  }: {
    oncreate: () => Promise<void>;
    onsignin: (handle: string) => Promise<void>;
    /** Debug builds only: sign in as a made-up account on an API with `DEV_AUTH=1`. */
    ondev?: (handle: string) => Promise<void>;
    /** Why the last sign-in failed, as the API wrote it. */
    lastError?: string | null;
  } = $props();

  let mode = $state<'start' | 'handle'>('start');
  let handle = $state('');
  let devHandle = $state('');
  let busy = $state<'' | 'create' | 'signin' | 'dev'>('');
  let error = $state('');
  const shown = $derived(error || lastError || '');

  async function run(kind: 'create' | 'signin' | 'dev') {
    error = '';
    busy = kind;
    try {
      if (kind === 'create') await oncreate();
      else if (kind === 'dev') await ondev?.(devHandle.trim().replace(/^@/, ''));
      else await onsignin(handle.trim().replace(/^@/, ''));
    } catch (e) {
      error = e instanceof Error ? e.message : 'Something went wrong. Try again.';
    } finally {
      busy = '';
    }
  }
</script>

<Screen title="" lead={mode === 'handle' ? 'back' : 'none'} onlead={() => ((mode = 'start'), (error = ''))}>
  <scrollView>
    <stackLayout padding={24}>
      <gridLayout width={96} height={96} borderRadius={32} class="tint" horizontalAlignment="center" marginTop={24}>
        <Icon name="pets" size={52} class="tint-ink" />
      </gridLayout>
      <label text="Dog Park" class="h1 ink center" marginTop={20} accessibilityRole={AccessibilityRole.Header} />
      <label text="Groups for the people you walk with: posts, events, live chat and private messages." class="soft center t-md" textWrap={true} marginTop={8} />

      {#if mode === 'start'}
        <Button text="Create an account" marginTop={40} busy={busy === 'create'} disabled={!!busy} hint="Opens a browser to make your Dog Park account. You need an invite code." ontap={() => run('create')} />
        <label text="Dog Park accounts are invite-only for now. Ask someone who runs Dog Park for an invite code; you enter it when you create your account." class="caption faint center" textWrap={true} marginTop={8} />
        <Button text="I already have an atproto account" variant="soft" marginTop={12} disabled={!!busy} ontap={() => (mode = 'handle')} />
        <label text="If you use Bluesky or another atproto app, you can sign in with that account instead. No invite code needed, and your posts stay in your own account." class="caption faint center" textWrap={true} marginTop={16} />
      {:else}
        <Field
          label="Your handle"
          bind:value={handle}
          hint="name.bsky.social"
          help="The handle you use on Bluesky or any other atproto app."
          keyboard="email"
          autocapitalize="none"
          autocorrect={false}
          returnKey="go"
          onreturn={() => handle.trim() && run('signin')}
          marginTop={40}
        />
        <Button text="Continue" marginTop={16} busy={busy === 'signin'} disabled={!handle.trim()} hint="Opens your account's sign-in page in a browser" ontap={() => run('signin')} />
      {/if}
      {#if shown}<InlineError text={shown} marginTop={16} />{/if}
      {#if ondev && mode === 'start'}
        <stackLayout class="surface-alt" borderRadius={16} padding={16} marginTop={32}>
          <label text="Development sign-in" class="h3 ink" />
          <label text="Debug builds only. Signs in as a made-up account on an API started with DEV_AUTH=1." class="caption soft" textWrap={true} marginTop={4} />
          <Field label="Handle" bind:value={devHandle} hint="alice.test" autocapitalize="none" autocorrect={false} returnKey="go" onreturn={() => devHandle.trim() && run('dev')} marginTop={12} />
          <Button text="Sign in for development" variant="soft" marginTop={12} busy={busy === 'dev'} disabled={!devHandle.trim() || (!!busy && busy !== 'dev')} ontap={() => run('dev')} />
        </stackLayout>
      {/if}
    </stackLayout>
  </scrollView>
</Screen>
