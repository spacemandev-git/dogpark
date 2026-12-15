<!--
  The frame around every group tab: the header with the viewer's membership state and the tab bar.
  A private group shows non-members its header and how to get in, and nothing else.
-->
<script lang="ts">
  import { hasPower, type GroupNotifySettings } from '@dogpark/shared';
  import type { Snippet } from 'svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Tabs from '../../ui/Tabs.svelte';
  import GroupHeader from '../../components/GroupHeader.svelte';
  import GroupNotifySheet from '../../components/GroupNotifySheet.svelte';
  import { groupPath } from '../../paths.ts';
  import type { GroupView } from '../../types.ts';

  interface Props {
    view: GroupView;
    tab: 'posts' | 'events' | 'channels' | 'members' | 'about';
    invitedBy?: string;
    busy?: boolean;
    onjoin: (message: string) => void;
    oncancelrequest: () => void;
    onrespondinvite: (accept: boolean) => void;
    onleave: () => void;
    /** The viewer's notification settings for this group; members only. */
    notifySettings?: GroupNotifySettings;
    /** Saves a change to them; answers false when it failed. */
    onnotifychange?: (change: Partial<GroupNotifySettings>) => Promise<boolean> | boolean;
    /** Opens the notification settings at once (the gallery). */
    notifyOpen?: boolean;
    /** Where the group stands in this community's app, when it is not one of its own. */
    standing?: Snippet;
    children: Snippet;
  }

  let { view, tab, invitedBy, busy = false, onjoin, oncancelrequest, onrespondinvite, onleave, notifySettings, onnotifychange, notifyOpen = false, standing, children }: Props = $props();
  // svelte-ignore state_referenced_locally
  let notifyShown = $state(notifyOpen);
  const canNotify = $derived(view.status === 'member' && !!notifySettings && !!onnotifychange);
  const base = $derived(groupPath(view.group.handle));
  const canRead = $derived(view.status === 'member' || view.group.visibility === 'public');
  const isAdmin = $derived(view.powers.length > 0);
  const adminSection = $derived(
    hasPower(view.powers, 'manageGroup') ? 'settings' : hasPower(view.powers, 'manageMembers') ? 'members' : hasPower(view.powers, 'moderate') ? 'moderation' : 'settings',
  );
  const tabs = $derived([
    { id: 'posts', label: 'Posts', href: base },
    { id: 'events', label: 'Events', href: `${base}/events` },
    { id: 'channels', label: 'Channels', href: `${base}/channels` },
    { id: 'members', label: 'Members', href: `${base}/members` },
    { id: 'about', label: 'About', href: `${base}/about` },
  ]);
</script>

<div class="group stack">
  <GroupHeader
    group={view.group}
    status={view.status}
    {invitedBy}
    {busy}
    {isAdmin}
    adminHref="{base}/admin/{adminSection}"
    {onjoin}
    {oncancelrequest}
    {onrespondinvite}
    {onleave}
    onnotifications={canNotify ? () => (notifyShown = true) : undefined}
  />
  {@render standing?.()}
  {#if canRead}
    <Tabs label="Group sections" items={tabs} active={tab} />
    <div class="tab-body">{@render children()}</div>
  {:else}
    <EmptyState
      icon="lock"
      title="This group is private"
      body={view.status === 'pending'
        ? 'Your request is waiting for an admin. Once you are in, you will see posts, events and channels here.'
        : 'Only members can see its posts, events and channels.'}
    />
  {/if}
</div>

{#if canNotify && notifySettings && onnotifychange}
  <GroupNotifySheet bind:open={notifyShown} groupName={view.group.name} settings={notifySettings} canManageMembers={hasPower(view.powers, 'manageMembers')} onchange={onnotifychange} />
{/if}

<style>
  .tab-body {
    margin-top: var(--space-xs);
  }
</style>
