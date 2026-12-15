<!-- The group's roles in display order, with their flair, powers and how many members hold each. -->
<script lang="ts">
  import { BUILTIN_ROLES, POWER_INFO, hasPower } from '@dogpark/shared';
  import Button from '../../ui/Button.svelte';
  import FlairBadge from '../../ui/FlairBadge.svelte';
  import Icon from '../../icons/Icon.svelte';
  import Tag from '../../ui/Tag.svelte';
  import { groupPath } from '../../paths.ts';
  import { isFlairColor, parsePowers } from '../../rows.ts';
  import { plural } from '../../format.ts';
  import type { GroupView } from '../../types.ts';
  import NoPermission from './NoPermission.svelte';

  interface Props {
    view: GroupView;
    holders: (roleId: string) => number;
  }

  let { view, holders }: Props = $props();
  const roles = $derived(view.roles.filter((r) => !r.isBot).sort((a, b) => a.position - b.position));
  const base = $derived(groupPath(view.group.handle, 'admin/roles'));
</script>

{#if !hasPower(view.powers, 'manageGroup')}
  <NoPermission power="manageGroup" />
{:else}
  <div class="stack">
    <div class="bar">
      <p class="muted">Roles give members powers and a flair next to their name.</p>
      <Button variant="primary" icon="plus" href="{base}/new">New role</Button>
    </div>
    <ul class="list" role="list">
      {#each roles as role (role.id)}
        {@const powers = parsePowers(role.powers)}
        <li>
          <a class="role" href="{base}/{encodeURIComponent(role.roleId)}">
            <span class="head">
              {#if isFlairColor(role.color)}<FlairBadge name={role.name} color={role.color} emoji={role.emoji} />{:else}<strong>{role.name}</strong>{/if}
              {#if role.roleId === BUILTIN_ROLES.admin || role.roleId === BUILTIN_ROLES.member}<Tag>Built in</Tag>{/if}
            </span>
            <span class="powers">{powers.length ? powers.map((p) => POWER_INFO[p].label).join(' · ') : 'No powers'}</span>
            <span class="count">{plural(holders(role.roleId), 'member')}</span>
            <span class="chev"><Icon name="chevronRight" /></span>
          </a>
        </li>
      {/each}
    </ul>
  </div>
{/if}

<style>
  .bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-md);
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    margin: 0;
  }
  .role {
    display: grid;
    grid-template-columns: 1fr auto;
    grid-template-areas: 'head chev' 'powers chev' 'count chev';
    gap: 4px var(--space-md);
    padding: var(--space-md) var(--space-lg);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
    text-decoration: none;
  }
  .role:hover {
    border-color: var(--control-line);
  }
  .head {
    grid-area: head;
    display: flex;
    gap: var(--space-sm);
    align-items: center;
    flex-wrap: wrap;
  }
  .powers {
    grid-area: powers;
    font-size: var(--text-sm);
    color: var(--ink-soft);
  }
  .count {
    grid-area: count;
    font-size: var(--text-sm);
    font-weight: var(--weight-semibold);
  }
  .chev {
    grid-area: chev;
    align-self: center;
    color: var(--ink-soft);
  }
</style>
