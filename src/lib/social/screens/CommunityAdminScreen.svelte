<!--
  Running the community, for people with `manageGroup` in its home group: every group of the
  community (private ones too, with what any group shows: name, size, admins; nothing from inside),
  deleting one with a reason the members are told and the group's name typed to confirm, the log of
  deletions, and who may start groups. The community's look, address, domain and usage are changed
  on the platform's page for it, linked at the top.
-->
<script lang="ts">
  import type { CommunityGroupInfo, CommunityGroupSettings, GroupDeletionInfo } from '@dogpark/shared';
  import { fullDateTime, plural } from '../format.ts';
  import { groupPath } from '../paths.ts';
  import { messageOf } from '../errors.ts';
  import Avatar from '../ui/Avatar.svelte';
  import Button from '../ui/Button.svelte';
  import EmptyState from '../ui/EmptyState.svelte';
  import InlineError from '../ui/InlineError.svelte';
  import Modal from '../ui/Modal.svelte';
  import RadioGroup from '../ui/RadioGroup.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import Tag from '../ui/Tag.svelte';
  import TextArea from '../ui/TextArea.svelte';
  import TextField from '../ui/TextField.svelte';
  import PageHeader from '../components/PageHeader.svelte';
  import type { LoadStatus } from '../types.ts';

  interface Props {
    communityName: string;
    /** The platform's page for this community: look, address, domain, usage. */
    settingsUrl: string;
    settingsHost: string;
    groups: readonly CommunityGroupInfo[];
    groupsStatus: LoadStatus;
    hasMore: boolean;
    loadingMore?: boolean;
    deletions: readonly GroupDeletionInfo[];
    deletionsStatus: LoadStatus;
    settings: CommunityGroupSettings | null;
    savingSettings?: boolean;
    onloadmore: () => void;
    onretry: () => void;
    onsettings: (settings: CommunityGroupSettings) => void;
    /** Deletes the group; rejects with what went wrong. */
    ondelete: (group: CommunityGroupInfo, reason: string) => Promise<void>;
  }

  let { communityName, settingsUrl, settingsHost, groups, groupsStatus, hasMore, loadingMore = false, deletions, deletionsStatus, settings, savingSettings = false, onloadmore, onretry, onsettings, ondelete }: Props = $props();

  let deleting = $state<CommunityGroupInfo | null>(null);
  let reason = $state('');
  let typed = $state('');
  let busy = $state(false);
  let problem = $state<string | null>(null);
  const confirmed = $derived(deleting !== null && typed.trim().toLowerCase() === deleting.name.trim().toLowerCase());

  function ask(group: CommunityGroupInfo) {
    deleting = group;
    reason = '';
    typed = '';
    problem = null;
  }

  async function remove() {
    if (!deleting || !confirmed) return;
    busy = true;
    problem = null;
    try {
      await ondelete(deleting, reason.trim());
      deleting = null;
    } catch (e) {
      problem = messageOf(e);
    } finally {
      busy = false;
    }
  }

  const asWords = $derived({ groupAdmin: 'as the group’s admin', communityAdmin: `as one who runs ${communityName}` } as const);
</script>

<PageHeader title="Run {communityName}" subtitle="Its groups, who may start them, and what was deleted." />

<div class="stack sections">
  <section class="card platform" aria-labelledby="c-look">
    <h2 id="c-look" class="section-title">Look, address and usage</h2>
    <p class="small">{communityName}’s name, color, icon, address and own domain, and how much it uses, are set on {settingsHost}.</p>
    <div><Button href={settingsUrl} iconEnd="link">Open {communityName}’s settings</Button></div>
  </section>

  <section class="card stack" aria-labelledby="c-create">
    <h2 id="c-create" class="section-title">Who can start groups</h2>
    {#if settings}
      <RadioGroup
        hint={savingSettings ? "Saving…" : undefined}
        legend="Who can start a group in {communityName}"
        value={settings.whoCreatesGroups}
        onchange={(value: string) => onsettings({ whoCreatesGroups: value === 'managers' ? 'managers' : 'members' })}
        options={[
          { value: 'members', label: 'Any member', description: `Anyone in ${communityName} can start a group.` },
          { value: 'managers', label: `Only people who run ${communityName}`, description: 'Members can still join and use every group.' },
        ]}
      />
    {:else}
      <Skeleton lines={2} />
    {/if}
  </section>

  <section class="stack" aria-labelledby="c-groups">
    <h2 id="c-groups" class="section-title">Groups</h2>
    <p class="small muted">Every group of {communityName}, private ones too. You see what each shows anyone, not what is inside.</p>
    {#if groupsStatus === 'loading'}
      <Skeleton lines={4} />
    {:else if groupsStatus === 'error'}
      <InlineError message="The groups could not be loaded." {onretry} />
    {:else}
      <ul role="list" class="list">
        {#each groups as group (group.did)}
          <li class="row-item">
            <Avatar name={group.name} seed={group.did} src={group.avatarUrl} size={44} shape="rounded" />
            <div class="info">
              <p class="name">
                <a href={groupPath(group.handle)}>{group.name}</a>
                {#if group.home}<Tag tone="brand">Home group</Tag>{/if}
                {#if group.visibility === 'private'}<Tag icon="lock">Private</Tag>{/if}
                {#if !group.listed}<Tag>Unlisted</Tag>{/if}
              </p>
              <p class="small muted">
                {plural(group.memberCount, 'member')} · Admins: {group.admins.map((a) => a.displayName || a.handle).join(', ') || 'none'}
              </p>
            </div>
            {#if group.home}
              <p class="small muted home-note">{communityName} itself; cannot be deleted.</p>
            {:else}
              <Button size="sm" variant="danger" icon="trash" onclick={() => ask(group)} aria-label="Delete {group.name}">Delete</Button>
            {/if}
          </li>
        {/each}
      </ul>
      {#if hasMore}<div><Button loading={loadingMore} onclick={onloadmore}>Show more groups</Button></div>{/if}
    {/if}
  </section>

  <section class="stack" aria-labelledby="c-log">
    <h2 id="c-log" class="section-title">Deleted groups</h2>
    {#if deletionsStatus === 'loading'}
      <Skeleton lines={2} />
    {:else if deletionsStatus === 'error'}
      <InlineError message="The list of deleted groups could not be loaded." {onretry} />
    {:else if deletions.length === 0}
      <EmptyState icon="trash" title="No groups deleted" body="When a group of {communityName} is deleted, by its admins or by you, it is noted here." />
    {:else}
      <ul role="list" class="list">
        {#each deletions as d (d.groupDid + d.deletedAt)}
          <li class="log">
            <p><strong>{d.name || 'A group'}</strong> was deleted by {d.by.displayName || d.by.handle} {asWords[d.as]}.</p>
            {#if d.reason}<p class="small">Reason: “{d.reason}”</p>{/if}
            <p class="small muted">{fullDateTime(d.deletedAt)}</p>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</div>

<Modal open={deleting !== null} title="Delete {deleting?.name ?? 'group'}?" onclose={() => (deleting = null)}>
  {#if deleting}
    <div class="stack">
      <p>This deletes {deleting.name} for its {plural(deleting.memberCount, 'member')}, with its posts, events and channels. It cannot be undone. Members are told it was deleted, with your reason.</p>
      <TextArea label="Reason, told to its members" bind:value={reason} maxlength={200} rows={3} />
      <TextField label="Type the group’s name to confirm: {deleting.name}" bind:value={typed} autocomplete="off" />
      {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
    </div>
  {/if}
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (deleting = null)}>Cancel</Button>
    <Button variant="danger" loading={busy} disabled={!confirmed} onclick={remove}>Delete group</Button>
  {/snippet}
</Modal>

<style>
  .sections {
    --gap: var(--space-xxl);
  }
  .sections > section {
    --gap: var(--space-md);
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    padding: var(--space-lg);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface);
  }
  .platform {
    background: var(--primary);
    border-color: transparent;
    color: var(--primary-ink);
  }
  .list {
    margin: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface);
  }
  .list > li + li {
    border-top: 1px solid var(--line);
  }
  .row-item {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-md);
  }
  .info {
    flex: 1 1 200px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .name {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs) var(--space-sm);
    font-weight: var(--weight-bold);
  }
  .name a {
    color: var(--ink);
  }
  .home-note {
    max-width: 18ch;
  }
  .log {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: var(--space-md);
  }
  .problem {
    color: var(--danger);
  }
</style>
