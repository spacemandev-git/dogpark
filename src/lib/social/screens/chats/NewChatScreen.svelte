<!-- Start a one-to-one chat with someone, or a group chat with several people and a name. -->
<script lang="ts">
  import { LIMITS, type UserSummary } from '@dogpark/shared';
  import Avatar from '../../ui/Avatar.svelte';
  import Banner from '../../ui/Banner.svelte';
  import Button from '../../ui/Button.svelte';
  import IconButton from '../../ui/IconButton.svelte';
  import Tabs from '../../ui/Tabs.svelte';
  import TextField from '../../ui/TextField.svelte';
  import PageHeader from '../../components/PageHeader.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import type { ChatKeyState } from '../../types.ts';
  import EncryptedBadge from './EncryptedBadge.svelte';

  interface Props {
    results: readonly UserSummary[];
    /** People without encrypted chat set up can't be added; their DIDs. */
    noKey?: ReadonlySet<string>;
    creating?: boolean;
    error?: string | null;
    /** Chats can only be started once this device holds the person's chat key. */
    keyState?: ChatKeyState;
    onsearch: (query: string) => void;
    oncreate: (chat: { kind: 'dm' | 'group'; title: string; members: string[] }) => void;
  }

  let { results, noKey = new Set(), creating = false, error = null, keyState = 'ready', onsearch, oncreate }: Props = $props();
  let kind = $state<'dm' | 'group'>('dm');
  let query = $state('');
  let title = $state('');
  let picked = $state<UserSummary[]>([]);
  const canCreate = $derived(kind === 'dm' ? picked.length === 1 : picked.length >= 2 && title.trim().length > 0);

  function pick(user: UserSummary) {
    if (kind === 'dm') picked = [user];
    else if (!picked.some((p) => p.did === user.did)) picked = [...picked, user];
    query = '';
  }
</script>

<PageHeader title="New chat" back={{ href: '/chats', label: 'Back to chats' }} />
<div class="stack">
  <EncryptedBadge />
  {#if keyState === 'notSetUp'}
    <EmptyState icon="lock" title="Set up encrypted chat first" body="Choose a recovery passphrase, then you can start chats.">
      {#snippet action()}<Button variant="primary" href="/onboarding?step=chat">Set up chat</Button>{/snippet}
    </EmptyState>
  {:else if keyState === 'locked'}
    <EmptyState icon="key" title="Unlock your chats first" body="Enter your recovery passphrase on this device, then you can start chats.">
      {#snippet action()}<Button variant="primary" href="/chats/unlock">Unlock</Button>{/snippet}
    </EmptyState>
  {:else}
  <Tabs
    label="Kind of chat"
    items={[
      { id: 'dm', label: 'One person' },
      { id: 'group', label: 'Group chat' },
    ]}
    active={kind}
    onselect={(id) => {
      kind = id as 'dm' | 'group';
      picked = picked.slice(0, kind === 'dm' ? 1 : LIMITS.chatMembersMax);
    }}
  />
  <div id="tabpanel-{kind}" role="tabpanel" class="stack">
    {#if kind === 'group'}
      <TextField label="Chat name" bind:value={title} maxlength={LIMITS.chatTitleMax} placeholder="Garden committee" hint="Encrypted too: only members see it." />
    {/if}
    {#if picked.length}
      <ul class="picked" role="list" aria-label="Chosen people">
        {#each picked as p (p.did)}
          <li>
            <Avatar name={p.displayName} seed={p.did} src={p.avatarUrl} size={28} />
            {p.displayName}
            <IconButton icon="close" label="Remove {p.displayName}" size={32} onclick={() => (picked = picked.filter((x) => x.did !== p.did))} />
          </li>
        {/each}
      </ul>
    {/if}
    <TextField label={kind === 'dm' ? 'Who do you want to message?' : 'Add people'} icon="search" type="search" bind:value={query} oninput={() => onsearch(query.trim())} placeholder="Name or @handle" />
    {#if query.trim()}
      {#if results.length === 0}
        <p class="muted small">No one matches. People appear here once they've signed in here.</p>
      {:else}
        <ul class="results" role="list">
          {#each results as user (user.did)}
            {@const missing = noKey.has(user.did)}
            <li>
              <button type="button" class="person" disabled={missing} onclick={() => pick(user)}>
                <Avatar name={user.displayName} seed={user.did} src={user.avatarUrl} size={40} />
                <span class="names"><strong>{user.displayName}</strong><span class="muted small">{missing ? "Hasn't set up encrypted chat yet" : `@${user.handle}`}</span></span>
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
    {#if error}<Banner tone="danger">{error}</Banner>{/if}
    <Button variant="primary" full loading={creating} disabled={!canCreate} onclick={() => oncreate({ kind, title: kind === 'group' ? title.trim() : '', members: picked.map((p) => p.did) })}>
      {kind === 'dm' ? 'Start chat' : `Create group chat${picked.length ? ` with ${picked.length}` : ''}`}
    </Button>
  </div>
  {/if}
</div>

<style>
  .picked {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-xs);
    margin: 0;
  }
  .picked li {
    display: inline-flex;
    align-items: center;
    gap: var(--space-xs);
    padding-left: 4px;
    border-radius: var(--radius-pill);
    background: var(--primary);
    color: var(--primary-ink);
    font-weight: var(--weight-semibold);
  }
  .picked :global(.icon-btn) {
    color: inherit;
  }
  .results {
    margin: 0;
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
    overflow: hidden;
  }
  .results li + li {
    border-top: 1px solid var(--line);
  }
  .person {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    width: 100%;
    padding: var(--space-sm) var(--space-md);
    min-height: 56px;
    border: 0;
    background: transparent;
    text-align: left;
    cursor: pointer;
  }
  .person:hover:not(:disabled) {
    background: var(--surface-alt);
  }
  .person:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }
  .person:focus-visible {
    outline-offset: -3px;
  }
  .names {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
</style>
