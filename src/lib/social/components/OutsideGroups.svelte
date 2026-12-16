<!--
  Groups from other communities that the person added to this community's app: listed apart from
  the community's own, each with where it comes from, and each removable (which only takes it off
  this app's lists; the person stays a member). Those of other communities on this site come from
  `groups`, those that live on another site from `remote`, each with a mark for unread notifications.

  "Add a group from another community" takes a community's address, a link to a group or a group's
  handle, and lists the communities the person can browse under it. A group on this site is shown
  and added as before; a community elsewhere is shown with its groups, each with Add, and the first
  Add there asks the person to agree to that site's terms before anything is sent.
-->
<script lang="ts">
  import { isApiError } from '@dogpark/client';
  import type { GroupSummary, RemoteCommunity, RemoteGroup, RemoteLookup } from '@dogpark/shared';
  import Avatar from '../ui/Avatar.svelte';
  import Button from '../ui/Button.svelte';
  import InlineError from '../ui/InlineError.svelte';
  import Modal from '../ui/Modal.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import TextField from '../ui/TextField.svelte';
  import HomeTerms from './HomeTerms.svelte';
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
    /** Groups that live on other sites. */
    remote?: readonly RemoteGroup[];
    remoteStatus?: 'idle' | 'loading' | 'ready' | 'error';
    remoteError?: string;
    /** Unread notifications of a group elsewhere. */
    unreadOf?: (group: RemoteGroup) => number;
    /** Where a group elsewhere lives, as its line says it. */
    whereOf?: (group: RemoteGroup) => string;
    /** Images of a site, through this app. */
    imageOf?: (url: string, home: string) => string;
    directory?: () => Promise<RemoteCommunity[]>;
    lookupRemote?: (q: string) => Promise<RemoteLookup>;
    /** Adds a group elsewhere, with the version of its site's terms just agreed to; then opens it. */
    onaddremote?: (group: { home: string; did: string; handle: string; terms: string | null }) => Promise<void>;
    onremoveremote?: (did: string) => Promise<void>;
    onretryremote?: () => void;
  }

  let {
    communityName,
    groups,
    status,
    error = '',
    lookup,
    onadd,
    onremove,
    onretry,
    remote = [],
    remoteStatus = 'ready',
    remoteError = '',
    unreadOf = () => 0,
    whereOf = (g) => `On ${g.home}`,
    imageOf = () => '',
    directory,
    lookupRemote,
    onaddremote,
    onremoveremote,
    onretryremote,
  }: Props = $props();

  let open = $state(false);
  let q = $state('');
  let finding = $state(false);
  let found = $state<GroupSummary | null>(null);
  let elsewhere = $state<RemoteLookup | null>(null);
  let problem = $state<string | null>(null);
  let adding = $state<string | null>(null);
  let removing = $state<string | null>(null);
  /** The group waiting for its site's terms to be agreed to. */
  let pendingTerms = $state<{ did: string; handle: string } | null>(null);
  /** Terms agreed to in this dialog, by site, so a second Add there does not ask again. */
  let agreed = $state<Record<string, string>>({});
  let communities = $state<RemoteCommunity[] | null>(null);
  let directoryProblem = $state<string | null>(null);

  const addedRemote = $derived(new Set(remote.map((g) => g.did)));
  const belongsHere = $derived(found?.community?.name === communityName);

  function reset() {
    q = '';
    found = null;
    elsewhere = null;
    problem = null;
    pendingTerms = null;
  }

  async function loadDirectory() {
    if (!directory) return;
    directoryProblem = null;
    try {
      communities = await directory();
    } catch (e) {
      directoryProblem = messageOf(e);
    }
  }

  function openDialog() {
    open = true;
    if (communities === null) void loadDirectory();
  }

  async function search(text: string) {
    if (!text) return;
    finding = true;
    problem = null;
    found = null;
    elsewhere = null;
    pendingTerms = null;
    try {
      // A group of this site first; then the address is asked of the site it names.
      found = await lookup(text).catch(() => null);
      if (!found && lookupRemote) elsewhere = await lookupRemote(text);
      if (!found && !elsewhere) problem = `No group answers to “${text}”. Check the address, or paste the link to the group.`;
    } catch (e) {
      problem = messageOf(e);
    } finally {
      finding = false;
    }
  }

  function find(event: SubmitEvent) {
    event.preventDefault();
    void search(q.trim());
  }

  function browse(host: string) {
    q = host;
    void search(host);
  }

  async function add() {
    if (!found) return;
    adding = found.did;
    problem = null;
    try {
      await onadd(found.did);
      open = false;
      reset();
    } catch (e) {
      problem = messageOf(e);
    } finally {
      adding = null;
    }
  }

  async function addRemote(group: { did: string; handle: string }) {
    if (!elsewhere || !onaddremote) return;
    const home = elsewhere.home;
    const terms = elsewhere.terms;
    if (terms && agreed[home] !== terms.version) {
      pendingTerms = group;
      return;
    }
    adding = group.did;
    problem = null;
    try {
      await onaddremote({ home, did: group.did, handle: group.handle, terms: terms ? terms.version : null });
      open = false;
      reset();
    } catch (e) {
      // Its terms changed since it was looked up: ask again, with the version now in force.
      if (isApiError(e, 'TermsRequired') && lookupRemote) {
        elsewhere = await lookupRemote(home).catch(() => elsewhere);
        if (elsewhere?.terms) {
          pendingTerms = group;
          return;
        }
      }
      problem = messageOf(e);
    } finally {
      adding = null;
    }
  }

  function agree() {
    if (!elsewhere?.terms || !pendingTerms) return;
    agreed[elsewhere.home] = elsewhere.terms.version;
    const group = pendingTerms;
    pendingTerms = null;
    void addRemote(group);
  }

  async function remove(did: string, isRemote: boolean) {
    removing = did;
    try {
      await (isRemote ? onremoveremote?.(did) : onremove(did));
    } catch (e) {
      problem = messageOf(e);
    } finally {
      removing = null;
    }
  }
</script>

<section aria-labelledby="outside-title" class="outside">
  <div class="head">
    <h2 id="outside-title" class="section-title">From other communities</h2>
    <Button size="sm" icon="plus" onclick={openDialog}>Add a group from another community</Button>
  </div>
  {#if status === 'error'}
    <InlineError message={error || 'These groups could not be loaded.'} {onretry} />
  {/if}
  {#if remoteStatus === 'error'}
    <InlineError message={remoteError || 'These groups could not be loaded.'} onretry={onretryremote} />
  {/if}
  {#if groups.length === 0 && remote.length === 0}
    {#if status === 'ready' && remoteStatus !== 'loading'}
      <p class="muted small">Groups you belong to in other communities can show here too, beside {communityName}’s own.</p>
    {/if}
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
          <Button size="sm" variant="ghost" loading={removing === group.did} onclick={() => remove(group.did, false)} aria-label="Remove {group.name} from {communityName}">Remove</Button>
        </li>
      {/each}
      {#each remote as group (group.did)}
        {@const unread = unreadOf(group)}
        <li class="item">
          <a class="link" href={groupPath(group.handle)}>
            <Avatar name={group.name} seed={group.did} src={group.avatarUrl} size={44} shape="rounded" />
            <span class="text">
              <span class="name">{group.name}</span>
              <span class="small muted">{whereOf(group)}</span>
            </span>
            {#if unread > 0}<span class="unread" aria-label={plural(unread, 'new notification')}>{unread > 99 ? '99+' : unread}</span>{/if}
          </a>
          <Button size="sm" variant="ghost" loading={removing === group.did} onclick={() => remove(group.did, true)} aria-label="Remove {group.name} from {communityName}">Remove</Button>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<Modal bind:open title="Add a group from another community" description="Find it by its community’s address, a link to it, or its handle." onclose={reset}>
  <form class="find" onsubmit={find}>
    <TextField label="Community address, group link or group handle" placeholder="bonfire.dogpark.space" bind:value={q} autocomplete="off" autocapitalize="off" spellcheck="false" />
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
  {:else if elsewhere && pendingTerms && elsewhere.terms}
    <div class="block">
      <HomeTerms home={elsewhere.home} homeName={elsewhere.homeName} terms={elsewhere.terms} onagree={agree} />
    </div>
  {:else if elsewhere}
    {@const there = elsewhere}
    <div class="block">
      {#if there.community}
        <div class="community">
          <Avatar name={there.community.name} seed={there.community.host} src={imageOf(there.community.iconUrl, there.home)} size={48} shape="rounded" />
          <div class="text">
            <p class="name">{there.community.name}</p>
            <p class="small muted">On {there.home}{there.community.memberCount !== null ? ` · ${plural(there.community.memberCount, 'member')}` : ''}</p>
          </div>
        </div>
        {#if there.community.description}<p class="small">{there.community.description}</p>{/if}
      {:else}
        <p class="name">{there.homeName || there.home}</p>
      {/if}
      {#if there.groups.length === 0}
        <p class="small muted">It has no groups you can add yet.</p>
      {:else}
        <ul role="list" class="list">
          {#each there.groups as group (group.did)}
            <li class="item">
              <span class="link">
                <Avatar name={group.name} seed={group.did} src={imageOf(group.avatarUrl, there.home)} size={44} shape="rounded" />
                <span class="text">
                  <span class="name">{group.name}</span>
                  <span class="small muted">
                    {group.visibility === 'private' ? 'Private' : 'Public'}{group.memberCount !== null ? ` · ${plural(group.memberCount, 'member')}` : ''}
                  </span>
                </span>
              </span>
              {#if addedRemote.has(group.did)}
                <Button size="sm" variant="ghost" href={groupPath(group.handle)}>Open</Button>
              {:else}
                <Button size="sm" variant="primary" loading={adding === group.did} onclick={() => addRemote(group)} aria-label="Add {group.name}">Add</Button>
              {/if}
            </li>
          {/each}
        </ul>
        <p class="small muted">Adding a group shows it with your groups here. You can join it after.</p>
      {/if}
    </div>
  {:else if directory && !finding}
    <div class="block">
      <h3 class="small muted">Communities you can browse</h3>
      {#if directoryProblem}
        <InlineError message={directoryProblem} onretry={loadDirectory} />
      {:else if communities === null}
        <Skeleton lines={3} />
      {:else if communities.length === 0}
        <p class="small muted">None are listed here yet. Ask someone for their community’s address.</p>
      {:else}
        <ul role="list" class="list">
          {#each communities as c (c.host)}
            <li>
              <button type="button" class="link row" onclick={() => browse(c.host)}>
                <Avatar name={c.name} seed={c.host} src={imageOf(c.iconUrl, c.home)} size={40} shape="rounded" />
                <span class="text">
                  <span class="name">{c.name}</span>
                  <span class="small muted">On {c.home}{c.memberCount !== null ? ` · ${plural(c.memberCount, 'member')}` : ''}</span>
                </span>
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
  {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
  {#snippet footer()}
    <Button variant="ghost" onclick={() => (open = false)}>Cancel</Button>
    {#if found && !belongsHere}
      <Button variant="primary" loading={adding === found.did} onclick={add}>Add to {communityName}</Button>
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
  .list > li + li {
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
  .row {
    width: 100%;
    padding: var(--space-sm) var(--space-md);
    border: 0;
    background: none;
    font: inherit;
    text-align: left;
    cursor: pointer;
  }
  .row:hover .name {
    text-decoration: underline;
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
  .unread {
    margin-left: auto;
    min-width: 24px;
    padding: 2px var(--space-xs);
    border-radius: 999px;
    background: var(--primary);
    color: var(--primary-ink);
    font-size: var(--text-sm);
    font-weight: var(--weight-bold);
    text-align: center;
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
  .block {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    margin-top: var(--space-lg);
  }
  .community {
    display: flex;
    align-items: center;
    gap: var(--space-md);
  }
  .problem {
    margin-top: var(--space-md);
    color: var(--danger);
  }
</style>
