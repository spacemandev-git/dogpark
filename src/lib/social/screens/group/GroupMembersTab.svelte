<!-- Who is in a group, with their role flairs. People with role powers come first. -->
<script lang="ts">
  import { BUILTIN_ROLES, hasPower } from '@dogpark/shared';
  import type { RoleRow } from '@dogpark/index';
  import Avatar from '../../ui/Avatar.svelte';
  import Button from '../../ui/Button.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import TextField from '../../ui/TextField.svelte';
  import PersonName from '../../components/PersonName.svelte';
  import { groupPath, profilePath } from '../../paths.ts';
  import { flairsFor, memberRoleIds } from '../../rows.ts';
  import { plural } from '../../format.ts';
  import type { GroupView, LoadStatus, MemberView } from '../../types.ts';

  interface Props {
    view: GroupView;
    members: readonly MemberView[];
    status: LoadStatus;
  }

  let { view, members, status }: Props = $props();
  let filter = $state('');
  const roles = $derived<RoleRow[]>(view.roles);
  const rank = (m: MemberView) => {
    const ids = memberRoleIds(m.membership);
    const positions = roles.filter((r) => ids.includes(r.roleId) && r.roleId !== BUILTIN_ROLES.member && !r.isBot).map((r) => r.position);
    return positions.length ? Math.min(...positions) : 1000;
  };
  const shown = $derived(
    members
      .filter((m) => !filter.trim() || `${m.user.displayName} ${m.user.handle}`.toLowerCase().includes(filter.trim().toLowerCase()))
      .sort((a, b) => rank(a) - rank(b) || a.user.displayName.localeCompare(b.user.displayName)),
  );
  const canManage = $derived(hasPower(view.powers, 'manageMembers'));
</script>

<div class="stack">
  <div class="bar">
    <TextField label="Find a member" hideLabel icon="search" type="search" placeholder="Find a member" bind:value={filter} />
    {#if canManage}<Button href={groupPath(view.group.handle, 'admin/members')} icon="settings">Manage</Button>{/if}
  </div>
  <p class="muted small">{plural(view.group.memberCount, 'member')}</p>
  {#if status === 'loading'}
    {#each { length: 5 }, i (i)}<div class="row"><Skeleton circle width="44px" /><Skeleton width="50%" /></div>{/each}
  {:else if shown.length === 0}
    <EmptyState compact icon="search" title="No one by that name" />
  {:else}
    <ul class="list" role="list">
      {#each shown as m (m.user.did)}
        <li class="member">
          <Avatar name={m.user.displayName} seed={m.user.did} src={m.user.avatarUrl} size={44} href={profilePath(m.user.handle)} />
          <PersonName user={m.user} flairs={flairsFor(memberRoleIds(m.membership), roles)} showHandle maxFlairs={3} />
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .bar {
    display: flex;
    gap: var(--space-sm);
    align-items: flex-end;
  }
  .bar > :global(.field) {
    flex: 1;
  }
  .list {
    display: flex;
    flex-direction: column;
    margin: 0;
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .member {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-md) var(--space-lg);
  }
  .member + .member {
    border-top: 1px solid var(--line);
  }
</style>
