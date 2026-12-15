<!--
  The "Find people" dialog the shell opens from every page: a search field over people's names and
  handles, as a combobox. Arrow keys move through the results, Enter opens a profile, Escape closes.
-->
<script lang="ts">
  import { goto } from '$app/navigation';
  import type { UserSummary } from '@dogpark/shared';
  import Avatar from '../ui/Avatar.svelte';
  import Modal from '../ui/Modal.svelte';
  import Spinner from '../ui/Spinner.svelte';
  import TextField from '../ui/TextField.svelte';
  import { communityName } from '../community.svelte.ts';
  import { profilePath } from '../paths.ts';

  interface Props {
    open?: boolean;
    search: (query: string) => Promise<UserSummary[]>;
  }

  let { open = $bindable(false), search }: Props = $props();
  const uid = $props.id();
  const listId = `${uid}-results`;
  const optionId = (i: number) => `${uid}-option-${i}`;

  let query = $state('');
  let results = $state<UserSummary[]>([]);
  let status = $state<'idle' | 'loading' | 'ready' | 'error'>('idle');
  let active = $state(-1);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;

  // The dialog focuses its first control (Close) when it opens; the field is where people type.
  $effect(() => {
    if (!open) return;
    const t = setTimeout(() => document.getElementById(`${uid}-input`)?.focus());
    return () => clearTimeout(t);
  });

  function reset() {
    clearTimeout(timer);
    seq++;
    query = '';
    results = [];
    status = 'idle';
    active = -1;
  }

  async function run(q: string) {
    const mine = ++seq;
    try {
      const users = await search(q);
      if (mine !== seq) return;
      results = users;
      active = users.length ? 0 : -1;
      status = 'ready';
    } catch {
      if (mine === seq) status = 'error';
    }
  }

  function oninput() {
    clearTimeout(timer);
    const q = query.trim().replace(/^@/, '');
    if (!q) {
      seq++;
      results = [];
      status = 'idle';
      active = -1;
      return;
    }
    status = 'loading';
    timer = setTimeout(() => run(q), 250);
  }

  function pick(user: UserSummary) {
    open = false;
    void goto(profilePath(user.handle));
  }

  function onkeydown(e: KeyboardEvent) {
    if (!results.length) {
      if (e.key === 'Enter') e.preventDefault();
      return;
    }
    if (e.key === 'ArrowDown') active = (active + 1) % results.length;
    else if (e.key === 'ArrowUp') active = active <= 0 ? results.length - 1 : active - 1;
    else if (e.key === 'Home' && e.ctrlKey) active = 0;
    else if (e.key === 'End' && e.ctrlKey) active = results.length - 1;
    else if (e.key === 'Enter' && active >= 0) pick(results[active]!);
    else return;
    e.preventDefault();
    document.getElementById(optionId(active))?.scrollIntoView({ block: 'nearest' });
  }

  const showList = $derived(status === 'ready' && results.length > 0);
</script>

<Modal bind:open title="Find people" size="sm" onclose={reset}>
  <div class="search">
    <TextField
      id="{uid}-input"
      label="Name or handle"
      hideLabel
      icon="search"
      type="search"
      placeholder="Name or @handle"
      autocomplete="off"
      spellcheck={false}
      role="combobox"
      aria-autocomplete="list"
      aria-expanded={showList}
      aria-controls={listId}
      aria-activedescendant={showList && active >= 0 ? optionId(active) : undefined}
      bind:value={query}
      {oninput}
      {onkeydown}
    />

    <p class="status" role="status">
      {#if status === 'idle'}
        Search by someone's name or their handle, such as @maya.pack.dogpark.space.
      {:else if status === 'loading'}
        <Spinner size={16} /> Searching…
      {:else if status === 'error'}
        Search isn't working right now. Check your connection and try again.
      {:else if results.length === 0}
        No one in {communityName()} matches “{query.trim()}”.
      {:else}
        <span class="visually-hidden">{results.length === 1 ? '1 person found' : `${results.length} people found`}. Use the arrow keys to choose, Enter to open.</span>
      {/if}
    </p>

    <!-- Keyboard choice happens on the field (aria-activedescendant); the options take pointer clicks only. -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <ul id={listId} class="results" role="listbox" aria-label="People" hidden={!showList}>
      {#each results as user, i (user.did)}
        <li id={optionId(i)} role="option" aria-selected={i === active} class={{ active: i === active }} onclick={() => pick(user)} onmousemove={() => (active = i)}>
          <Avatar name={user.displayName || user.handle} seed={user.did} src={user.avatarUrl} size={40} />
          <span class="who">
            <span class="name">{user.displayName || user.handle}</span>
            <span class="handle">@{user.handle}</span>
          </span>
        </li>
      {/each}
    </ul>

    <p class="groups-hint">Looking for a group? <a href="/groups" onclick={() => (open = false)}>Search groups</a></p>
  </div>
</Modal>

<style>
  .search {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }
  .status {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    min-height: 24px;
    color: var(--ink-soft);
    font-size: var(--text-sm);
  }
  .results {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    padding: 0;
    list-style: none;
    max-height: min(50dvh, 420px);
    overflow-y: auto;
  }
  .results[hidden] {
    display: none;
  }
  li {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    min-height: 56px;
    padding: var(--space-xs) var(--space-sm);
    border-radius: var(--radius-md);
    cursor: pointer;
  }
  li.active {
    background: var(--surface-alt);
  }
  .who {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .name {
    font-weight: var(--weight-bold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .handle {
    color: var(--ink-soft);
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }
  .groups-hint {
    margin-top: var(--space-sm);
    padding-top: var(--space-md);
    border-top: 1px solid var(--line);
    color: var(--ink-soft);
    font-size: var(--text-sm);
  }
</style>
