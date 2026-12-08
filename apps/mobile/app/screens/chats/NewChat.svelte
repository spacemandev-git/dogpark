<!--
  New chat, as a modal: pick one person for a direct chat, or several (and a name) for a group chat.
  People who have not set up encrypted chat are shown but cannot be picked, with the reason.
-->
<script lang="ts">
  import { AccessibilityRole, AccessibilityState } from '@nativescript/core';
  import { LIMITS, type UserSummary } from '@dogpark/shared';
  import Screen from '../../ui/Screen.svelte';
  import SearchField from '../../ui/SearchField.svelte';
  import Field from '../../ui/Field.svelte';
  import Chip from '../../ui/Chip.svelte';
  import Button from '../../ui/Button.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import Icon from '../../ui/Icon.svelte';
  import InlineError from '../../ui/InlineError.svelte';

  let { onsearch, oncreate, onclose }: {
    /** People search; `canMessage` is false for people without an encryption key. */
    onsearch: (q: string) => Promise<(UserSummary & { canMessage: boolean })[]>;
    oncreate: (kind: 'dm' | 'group', dids: string[], title: string) => Promise<void>;
    onclose: () => void;
  } = $props();

  let query = $state('');
  let found = $state<(UserSummary & { canMessage: boolean })[]>([]);
  let picked = $state<UserSummary[]>([]);
  let title = $state('');
  let busy = $state(false);
  let error = $state('');
  let timer: ReturnType<typeof setTimeout> | undefined;

  function typed(v: string) {
    query = v;
    clearTimeout(timer);
    if (!v.trim()) {
      found = [];
      return;
    }
    timer = setTimeout(async () => {
      try {
        found = await onsearch(v);
      } catch {
        found = [];
      }
    }, 250);
  }

  function toggle(u: UserSummary) {
    picked = picked.some((p) => p.did === u.did) ? picked.filter((p) => p.did !== u.did) : [...picked, u];
  }

  async function create() {
    error = '';
    busy = true;
    try {
      await oncreate(picked.length === 1 ? 'dm' : 'group', picked.map((p) => p.did), title.trim());
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not start the chat.';
    } finally {
      busy = false;
    }
  }
</script>

<Screen title="New chat" lead="close" onlead={onclose}>
  {#snippet headerExtra()}
    <SearchField hint="Search people by name or handle" value={query} onchange={(v) => typed(v)} />
  {/snippet}
  <gridLayout rows="auto, *, auto">
    <stackLayout row={0}>
      {#if picked.length}
        <wrapLayout padding="0 16 8 16">
          {#each picked as p (p.did)}
            <Chip text={p.displayName} icon="close" on={true} marginRight={6} marginBottom={6} ontap={() => toggle(p)} />
          {/each}
        </wrapLayout>
      {/if}
      {#if picked.length > 1}
        <Field label="Chat name (optional)" bind:value={title} maxLength={LIMITS.chatTitleMax} hint="Saturday walk organisers" margin="0 16 8 16" />
      {/if}
    </stackLayout>
    <scrollView row={1}>
      <stackLayout>
        {#if !query.trim() && picked.length === 0}
          <label text="Find someone from your groups. Chats are end-to-end encrypted, so both of you need encrypted chat set up." class="soft" textWrap={true} margin="16" />
        {:else if query.trim() && found.length === 0}
          <label text="No one found." class="soft" margin="16" />
        {/if}
        {#each found as u (u.did)}
          {@const on = picked.some((p) => p.did === u.did)}
          <gridLayout rows="auto" columns="auto, *, auto" class="row" opacity={u.canMessage ? 1 : 0.6} ontap={u.canMessage ? () => toggle(u) : undefined}
            accessible={true} accessibilityRole={AccessibilityRole.Checkbox} accessibilityState={on ? AccessibilityState.Checked : AccessibilityState.Unchecked} accessibilityLabel={`${u.displayName}${u.canMessage ? '' : ', has not set up encrypted chat'}`}>
            <Avatar col={0} name={u.displayName} id={u.did} src={u.avatarUrl} />
            <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
              <label text={u.displayName} class="ink w-bold" />
              <label text={u.canMessage ? `@${u.handle}` : 'Has not set up encrypted chat yet'} class="caption soft" />
            </stackLayout>
            {#if u.canMessage}<Icon col={2} name={on ? 'checkCircle' : 'add'} class={on ? 'brand' : 'faint'} verticalAlignment="middle" />{/if}
          </gridLayout>
        {/each}
      </stackLayout>
    </scrollView>
    <stackLayout row={2} padding={16}>
      {#if error}<InlineError text={error} marginBottom={8} />{/if}
      <Button text={picked.length > 1 ? `Start group chat with ${picked.length} people` : 'Start chat'} busy={busy} disabled={picked.length === 0} ontap={create} />
    </stackLayout>
  </gridLayout>
</Screen>
