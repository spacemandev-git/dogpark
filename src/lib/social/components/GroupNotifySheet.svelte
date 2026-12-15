<!--
  A member's notification settings for one group, in a sheet: one row per kind of notification.
  Each change saves as it is made. Join requests show only to people who can let members in.
-->
<script lang="ts">
  import { GROUP_NOTIFY_DEFAULTS, type GroupNotifySettings, type NotifyLevel } from '@dogpark/shared';
  import Button from '../ui/Button.svelte';
  import Modal from '../ui/Modal.svelte';
  import NotifyLevelRow from './NotifyLevelRow.svelte';

  interface Props {
    open?: boolean;
    groupName: string;
    settings: GroupNotifySettings;
    canManageMembers: boolean;
    /** Saves a change; answers false when it failed. */
    onchange: (change: Partial<GroupNotifySettings>) => Promise<boolean> | boolean;
  }

  let { open = $bindable(false), groupName, settings, canManageMembers, onchange }: Props = $props();
  let busy = $state(false);

  const rows = $derived(
    (
      [
        { key: 'posts', label: 'New posts', description: 'Every post in this group.' },
        { key: 'comments', label: 'Comments and replies', description: 'On your posts and comments.' },
        { key: 'mentions', label: 'Mentions', description: 'Someone mentions you with @.' },
        { key: 'events', label: 'New events', description: 'An event is added to this group.' },
        { key: 'requests', label: 'Join requests', description: 'Someone asks to join.' },
      ] as const
    ).filter((r) => r.key !== 'requests' || canManageMembers),
  );
  const allOff = $derived(rows.every((r) => settings[r.key] === 'off'));
  const isDefault = $derived((Object.keys(GROUP_NOTIFY_DEFAULTS) as (keyof GroupNotifySettings)[]).every((k) => settings[k] === GROUP_NOTIFY_DEFAULTS[k]));

  async function setAll(change: Partial<GroupNotifySettings>) {
    busy = true;
    await onchange(change);
    busy = false;
  }
</script>

<Modal bind:open title="Notifications" description="What {groupName} tells you about. Push notifications go to your phone or browser; everything also shows in your Notifications list." variant="sheet">
  <div class="rows">
    {#each rows as row (row.key)}
      <NotifyLevelRow label={row.label} description={row.description} value={settings[row.key]} disabled={busy} onchange={(level: NotifyLevel) => onchange({ [row.key]: level })} />
    {/each}
  </div>
  {#snippet footer()}
    <Button variant="ghost" disabled={busy || isDefault} onclick={() => setAll({ ...GROUP_NOTIFY_DEFAULTS })}>Back to defaults</Button>
    <Button variant="secondary" loading={busy} disabled={allOff} onclick={() => setAll({ posts: 'off', comments: 'off', mentions: 'off', events: 'off', requests: 'off' })}>Turn all off</Button>
  {/snippet}
</Modal>

<style>
  .rows > :global(* + *) {
    border-top: 1px solid var(--line);
  }
</style>
