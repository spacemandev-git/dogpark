<!-- Create or edit a channel: name, description, and which roles may read and write it. -->
<script lang="ts">
  import { BUILTIN_ROLES, LIMITS, hasPower } from '@dogpark/shared';
  import type { ChannelRow } from '@dogpark/index';
  import Banner from '../ui/Banner.svelte';
  import Button from '../ui/Button.svelte';
  import Checkbox from '../ui/Checkbox.svelte';
  import RadioGroup from '../ui/RadioGroup.svelte';
  import TextArea from '../ui/TextArea.svelte';
  import TextField from '../ui/TextField.svelte';
  import ConfirmDialog from '../components/ConfirmDialog.svelte';
  import PageHeader from '../components/PageHeader.svelte';
  import { groupPath } from '../paths.ts';
  import { parseStringList } from '../rows.ts';
  import type { GroupView } from '../types.ts';
  import type { ChannelDraft } from './drafts.ts';
  import NoPermission from './admin/NoPermission.svelte';

  interface Props {
    view: GroupView;
    channel?: ChannelRow;
    saving?: boolean;
    error?: string | null;
    onsave: (draft: ChannelDraft) => void;
    ondelete?: () => void;
  }

  let { view, channel, saving = false, error = null, onsave, ondelete }: Props = $props();
  // svelte-ignore state_referenced_locally
  const start = channel;
  let name = $state(start?.name ?? '');
  let description = $state(start?.description ?? '');
  let readRoles = $state<string[]>(start ? parseStringList(start.readRoles) : []);
  let access = $state<'everyone' | 'roles'>(start && parseStringList(start.readRoles).length ? 'roles' : 'everyone');
  let confirmDelete = $state(false);
  const roles = $derived(view.roles.filter((r) => !r.isBot && r.roleId !== BUILTIN_ROLES.member).sort((a, b) => a.position - b.position));
  const back = $derived(groupPath(view.group.handle, 'channels'));
</script>

<PageHeader title={channel ? `Edit #${channel.name}` : 'New channel'} subtitle={view.group.name} back={{ href: back, label: 'Back to channels' }} />

{#if !hasPower(view.powers, 'manageChannels')}
  <NoPermission power="manageChannels" />
{:else}
  <form
    class="card stack"
    onsubmit={(e) => {
      e.preventDefault();
      if (!name.trim()) return;
      onsave({ name: name.trim(), description: description.trim(), readRoles: access === 'everyone' ? [] : readRoles });
    }}
  >
    <TextField label="Channel name" bind:value={name} maxlength={LIMITS.channelNameMax} prefix="#" placeholder="general" />
    <TextArea label="Description (optional)" bind:value={description} rows={2} maxlength={300} hint="Shown at the top of the channel." />
    <RadioGroup
      legend="Who can read and write"
      bind:value={access}
      options={[
        { value: 'everyone', label: 'Every member', description: 'Anyone in the group.' },
        { value: 'roles', label: 'Only some roles', description: 'For organisers, volunteers or other teams.' },
      ]}
    />
    {#if access === 'roles'}
      <fieldset class="roles">
        <legend class="visually-hidden">Roles that can use the channel</legend>
        {#each roles as role (role.id)}
          <Checkbox label={role.name} checked={readRoles.includes(role.roleId)} onchange={(on) => (readRoles = on ? [...readRoles, role.roleId] : readRoles.filter((r) => r !== role.roleId))} />
        {/each}
      </fieldset>
      {#if readRoles.length === 0}<Banner tone="warning">Choose at least one role, or let every member in.</Banner>{/if}
    {/if}
    <Banner tone="info" icon="globe">Channel messages are not end-to-end encrypted, so moderators can review them. Use a chat for private conversations.</Banner>
    {#if error}<Banner tone="danger">{error}</Banner>{/if}
    <div class="row actions">
      {#if channel && ondelete}<Button variant="danger" icon="trash" onclick={() => (confirmDelete = true)}>Delete channel</Button>{/if}
      <span class="spacer"></span>
      <Button href={back} variant="ghost">Cancel</Button>
      <Button type="submit" variant="primary" loading={saving} disabled={!name.trim() || (access === 'roles' && readRoles.length === 0)}>{channel ? 'Save' : 'Create channel'}</Button>
    </div>
  </form>
  {#if channel && ondelete}
    <ConfirmDialog bind:open={confirmDelete} title="Delete #{channel.name}?" body="Its messages are removed for everyone. This cannot be undone." confirmLabel="Delete channel" onconfirm={ondelete} />
  {/if}
{/if}

<style>
  .card {
    padding: var(--space-xl);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .roles {
    border: 0;
    margin: 0;
    padding: 0 var(--space-md);
  }
  .actions {
    flex-wrap: wrap;
  }
  .spacer {
    flex: 1;
  }
</style>
