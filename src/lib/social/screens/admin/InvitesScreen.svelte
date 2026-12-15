<!-- Invite people by searching for them, and see or cancel invites that haven't been answered. -->
<script lang="ts">
  import { hasPower, type UserSummary } from '@dogpark/shared';
  import type { GroupInviteRow } from '@dogpark/index';
  import Avatar from '../../ui/Avatar.svelte';
  import Button from '../../ui/Button.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import TextField from '../../ui/TextField.svelte';
  import { relativeTime } from '../../format.ts';
  import type { GroupView, People } from '../../types.ts';
  import NoPermission from './NoPermission.svelte';

  interface Props {
    view: GroupView;
    invites: readonly GroupInviteRow[];
    people: People;
    searchResults: readonly UserSummary[];
    /** DIDs already in the group, so they aren't offered. */
    memberDids: ReadonlySet<string>;
    now?: number;
    onsearch: (query: string) => void;
    oninvite: (did: string) => void;
    oncancel: (did: string) => void;
  }

  let { view, invites, people, searchResults, memberDids, now, onsearch, oninvite, oncancel }: Props = $props();
  let query = $state('');
  const invited = $derived(new Set(invites.map((i) => i.memberDid)));
</script>

{#if !hasPower(view.powers, 'manageMembers')}
  <NoPermission power="manageMembers" />
{:else}
  <div class="stack">
    <section class="card stack" aria-labelledby="inv-new">
      <h2 id="inv-new" class="section-title">Invite someone</h2>
      <TextField label="Search by name or handle" icon="search" type="search" bind:value={query} oninput={() => onsearch(query.trim())} placeholder="Name or @handle" />
      {#if query.trim()}
        {#if searchResults.length === 0}
          <p class="muted small">No one matches “{query.trim()}”. They need to have signed in to Dog Park once.</p>
        {:else}
          <ul class="list" role="list">
            {#each searchResults as user (user.did)}
              <li class="person">
                <Avatar name={user.displayName} seed={user.did} src={user.avatarUrl} size={40} />
                <span class="names"><strong>{user.displayName}</strong><span class="muted small">@{user.handle}</span></span>
                {#if memberDids.has(user.did)}
                  <span class="muted small">Member</span>
                {:else if invited.has(user.did)}
                  <span class="muted small">Invited</span>
                {:else}
                  <Button size="sm" icon="mail" onclick={() => oninvite(user.did)}>Invite</Button>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      {/if}
    </section>

    <section class="stack" aria-labelledby="inv-pending" style:--gap="var(--space-sm)">
      <h2 id="inv-pending" class="section-title">Waiting for an answer</h2>
      {#if invites.length === 0}
        <EmptyState compact icon="mail" title="No open invites" />
      {:else}
        <ul class="list card-list" role="list">
          {#each invites as inv (inv.id)}
            {@const user = people.get(inv.memberDid)}
            <li class="person">
              <Avatar name={user?.displayName ?? 'Someone'} seed={inv.memberDid} src={user?.avatarUrl} size={40} />
              <span class="names">
                <strong>{user?.displayName ?? 'Someone'}</strong>
                <span class="muted small">Invited {relativeTime(inv.createdAt, now)} by {people.get(inv.invitedBy)?.displayName ?? 'an admin'}</span>
              </span>
              <Button size="sm" variant="ghost" onclick={() => oncancel(inv.memberDid)}>Cancel</Button>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  </div>
{/if}

<style>
  .card {
    padding: var(--space-xl);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .list {
    margin: 0;
    display: flex;
    flex-direction: column;
  }
  .card-list {
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .person {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-sm) var(--space-md);
  }
  .person + .person {
    border-top: 1px solid var(--line);
  }
  .names {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
</style>
