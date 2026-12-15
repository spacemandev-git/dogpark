<!--
  Groups from other communities that the person added to this community's app: listed apart from
  the community's own, each with the community it comes from, and each removable (which only takes
  it off this app's lists; the person stays a member). "Add a group from another community" finds a
  group by its address, its link, or its community's domain, shows it, and adds it.
-->
<script lang="ts">
  import type { GroupSummary } from '@dogpark/shared';
  import Avatar from '../ui/Avatar.svelte';
  import Button from '../ui/Button.svelte';
  import InlineError from '../ui/InlineError.svelte';
  import Modal from '../ui/Modal.svelte';
  import TextField from '../ui/TextField.svelte';
  import { plural } from '../format.ts';
  import { groupPath } from '../paths.ts';
  import { messageOf } from '../errors.ts';

  interface Props {
    communityName: string;
    groups: readonly GroupSummary[];
    status: 'idle' | 'loading' | 'ready' | 'error';
    error?: string;
    lookup: (q: string) => Promise<GroupSummary | null>;
    onadd: (did: string) => Promise<void>;
    onremove: (did: string) => Promise<void>;
    onretry?: () => void;
  }

  let { communityName, groups, status, error = '', lookup, onadd, onremove, onretry }: Props = $props();

  let open = $state(false);
  let q = $state('');
  let finding = $state(false);
  let found = $state<GroupSummary | null>(null);
  let problem = $state<string | null>(null);
  let adding = $state(false);
  let removing = $state<string | null>(null);

  function reset() {
    q = '';
    found = null;
    problem = null;
  }

  async function find(event: SubmitEvent) {
    event.preventDefault();
    const text = q.trim();
    if (!text) return;
    finding = true;
    problem = null;
    found = null;
    try {
      found = await lookup(text);
      if (!found) problem = `No group answers to “${text}”. Check the address, or paste the link to the group.`;
    } catch (e) {
      problem = messageOf(e);
    } finally {
      finding = false;
    }
  }

  async function add() {
    if (!found) return;
    adding = true;
    problem = null;
    try {
      await onadd(found.did);
      open = false;
      reset();
    } catch (e) {
      problem = messageOf(e);
    } finally {
      adding = false;
    }
  }

  async function remove(did: string) {
    removing = did;
    try {
      await onremove(did);
    } finally {
      removing = null;
    }
  }

  const belongsHere = $derived(found?.community?.name === communityName);
</script>

<section aria-labelledby="outside-title" class="outside">
  <div class="head">
    <h2 id="outside-title" class="section-title">From other communities</h2>
    <Button size="sm" icon="plus" onclick={() => (open = true)}>Add a group from another community</Button>
  </div>
  {#if status === 'error'}
    <InlineError message={error || 'These groups could not be loaded.'} {onretry} />
  {:else if groups.length === 0 && status === 'ready'}
    <p class="muted small">Groups you belong to in other communities can show here too, beside {communityName}’s own.</p>
  {:else}
    <ul role="list" class="list">
      {#each groups as group (group.did)}
        <li class="item">
          <a class="link" href={groupPath(group.handle)}>
            <Avatar name={group.name} seed={group.did} src={group.avatarUrl} size={44} shape="rounded" />
            <span class="text">
              <span class="name">{group.name}</span>
              <span class="small muted">From {group.community?.name ?? 'outside any community'} · {plural(group.memberCount, 'member')}</span>
            </span>
          </a>
          <Button size="sm" variant="ghost" loading={removing === group.did} onclick={() => remove(group.did)} aria-label="Remove {group.name} from {communityName}">Remove</Button>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<Modal bind:open title="Add a group from another community" description="Find it by its address, a link to it, or its community’s domain." onclose={reset}>
  <form class="find" onsubmit={find}>
    <TextField label="Group address, link or domain" placeholder="plots.groups.example or meadow.dogpark.space" bind:value={q} autocomplete="off" autocapitalize="off" spellcheck="false" />
    <Button type="submit" loading={finding} disabled={!q.trim()}>Find</Button>
  </form>
  {#if found}
    <div class="preview">
      <Avatar name={found.name} seed={found.did} src={found.avatarUrl} size={56} shape="rounded" />
      <div class="text">
        <p class="name">{found.name}</p>
        <p class="small muted">{found.community ? `From ${found.community.name}` : 'Not part of any community'} · {plural(found.memberCount, 'member')} · {found.visibility === 'private' ? 'Private' : 'Public'}</p>
        {#if found.description}<p class="small">{found.description}</p>{/if}
      </div>
    </div>
    {#if belongsHere}
      <p class="small muted">This group is already one of {communityName}’s own.</p>
    {/if}
  {/if}
  {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (open = false)}>Cancel</Button>
    {#if found && !belongsHere}
      <Button variant="primary" loading={adding} onclick={add}>Add to {communityName}</Button>
    {/if}
  {/snippet}
</Modal>

<style>
  .outside {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    margin-bottom: var(--space-xxl);
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
  }
  .list {
    display: flex;
    flex-direction: column;
    margin: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface);
  }
  .item {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-sm) var(--space-md);
  }
  .item + .item {
    border-top: 1px solid var(--line);
  }
  .link {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--space-md);
    min-height: 56px;
    color: var(--ink);
    text-decoration: none;
  }
  .text {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 2px;
  }
  .name {
    font-weight: var(--weight-bold);
  }
  .find {
    display: flex;
    align-items: flex-end;
    gap: var(--space-sm);
  }
  .find :global(.field) {
    flex: 1;
  }
  .preview {
    display: flex;
    gap: var(--space-md);
    margin-top: var(--space-lg);
    padding: var(--space-md);
    border-radius: var(--radius-lg);
    background: var(--surface-alt);
  }
  .problem {
    margin-top: var(--space-md);
    color: var(--danger);
  }
</style>
