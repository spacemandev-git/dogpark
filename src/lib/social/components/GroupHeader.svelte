<!--
  The top of a group: banner, avatar, name, privacy and size, and the viewer's way in: join, request,
  requested (cancel), invited (accept or decline), or member (notification settings, leave).
-->
<script lang="ts">
  import { LIMITS, type JoinPolicy, type ViewerGroupStatus } from '@dogpark/shared';
  import type { GroupRow } from '@dogpark/index';
  import Avatar from '../ui/Avatar.svelte';
  import Banner from '../ui/Banner.svelte';
  import Button from '../ui/Button.svelte';
  import Menu from '../ui/Menu.svelte';
  import Modal from '../ui/Modal.svelte';
  import Tag from '../ui/Tag.svelte';
  import TextArea from '../ui/TextArea.svelte';
  import type { MenuItem } from '../ui/types.ts';
  import { plural } from '../format.ts';
  import ConfirmDialog from './ConfirmDialog.svelte';

  interface Props {
    group: GroupRow;
    status: ViewerGroupStatus;
    /** Who invited the viewer, when `status` is `invited`. */
    invitedBy?: string;
    isAdmin?: boolean;
    adminHref?: string;
    busy?: boolean;
    onjoin?: (message: string) => void;
    oncancelrequest?: () => void;
    onrespondinvite?: (accept: boolean) => void;
    onleave?: () => void;
    /** Opens the member's notification settings for this group. */
    onnotifications?: () => void;
  }

  let { group, status, invitedBy, isAdmin = false, adminHref, busy = false, onjoin, oncancelrequest, onrespondinvite, onleave, onnotifications }: Props = $props();
  const policy = $derived(group.joinPolicy as JoinPolicy);
  let requestOpen = $state(false);
  let message = $state('');
  let leaveOpen = $state(false);

  const memberMenu = $derived<MenuItem[]>([
    ...(onnotifications ? [{ label: 'Notifications', icon: 'bell', onselect: onnotifications } satisfies MenuItem] : []),
    ...(onleave ? [{ label: 'Leave group', icon: 'signOut', danger: true, onselect: () => (leaveOpen = true) } satisfies MenuItem] : []),
  ]);
</script>

<header class="group-header">
  <div class="banner">{#if group.bannerUrl}<img src={group.bannerUrl} alt="" />{/if}</div>
  <div class="main">
    <span class="avatar"><Avatar name={group.name} seed={group.did} src={group.avatarUrl} size={88} shape="rounded" /></span>
    <div class="titles">
      <h1>{group.name}</h1>
      <p class="facts">
        <Tag icon={group.visibility === 'private' ? 'lock' : 'globe'}>{group.visibility === 'private' ? 'Private group' : 'Public group'}</Tag>
        <span>{plural(group.memberCount, 'member')}</span>
        <span class="handle">@{group.handle}</span>
      </p>
    </div>
    <div class="actions">
      {#if status === 'member'}
        <Tag tone="brand" icon="check">Member</Tag>
        {#if isAdmin && adminHref}<Button href={adminHref} icon="settings" size="sm">Manage</Button>{/if}
        {#if memberMenu.length}<Menu label="Membership options" items={memberMenu} />{/if}
      {:else if status === 'pending'}
        <Button size="sm" variant="secondary" loading={busy} onclick={oncancelrequest}>Cancel request</Button>
      {:else if status === 'none' && policy === 'open'}
        <Button variant="primary" icon="userPlus" loading={busy} onclick={() => onjoin?.('')}>Join group</Button>
      {:else if status === 'none' && policy === 'approval'}
        <Button variant="primary" icon="userPlus" loading={busy} onclick={() => (requestOpen = true)}>Ask to join</Button>
      {/if}
    </div>
  </div>
  {#if status === 'invited'}
    <Banner tone="success" icon="mail" title="You're invited">
      {invitedBy ? `${invitedBy} invited you to join ${group.name}.` : `You've been invited to join ${group.name}.`}
      {#snippet action()}
        <div class="row">
          <Button size="sm" variant="ghost" onclick={() => onrespondinvite?.(false)}>Decline</Button>
          <Button size="sm" variant="primary" loading={busy} onclick={() => onrespondinvite?.(true)}>Accept and join</Button>
        </div>
      {/snippet}
    </Banner>
  {:else if status === 'pending'}
    <Banner tone="info" title="Request sent">The group's admins will review it. You'll get a notification when they decide.</Banner>
  {:else if status === 'none' && policy === 'invite'}
    <Banner tone="info" icon="lock" title="Invite only">People join this group when an admin invites them.</Banner>
  {/if}
</header>

<Modal bind:open={requestOpen} title="Ask to join {group.name}" description="The admins see your name, your handle and this message.">
  <TextArea label="Message to the admins (optional)" bind:value={message} rows={4} maxlength={LIMITS.joinMessageMax} placeholder="Say hello, or why you'd like to join." />
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (requestOpen = false)}>Cancel</Button>
    <Button
      variant="primary"
      onclick={() => {
        requestOpen = false;
        onjoin?.(message.trim());
      }}>Send request</Button
    >
  {/snippet}
</Modal>

<ConfirmDialog
  bind:open={leaveOpen}
  title="Leave {group.name}?"
  body={group.visibility === 'private' ? 'You will stop seeing its posts, events and channels. To come back you will need to be let in again.' : 'You will stop seeing its posts in your home feed and leave its channels.'}
  confirmLabel="Leave group"
  onconfirm={() => onleave?.()}
/>

<style>
  .group-header {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }
  .banner {
    height: clamp(120px, 22vw, 220px);
    border-radius: var(--radius-lg);
    background: var(--primary);
    overflow: hidden;
  }
  .banner img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .main {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--space-md) var(--space-lg);
    padding: 0 var(--space-sm);
    margin-top: -52px;
  }
  .avatar {
    border: 4px solid var(--bg);
    border-radius: 28px;
    background: var(--bg);
  }
  .titles {
    flex: 1 1 260px;
    min-width: 0;
  }
  h1 {
    font-size: var(--text-xxl);
  }
  .facts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs) var(--space-md);
    color: var(--ink-soft);
    font-size: var(--text-sm);
    margin-top: var(--space-xs);
  }
  .handle {
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
  }
</style>
