<!-- About a group: its description, how it works, its posting area on a map, and what each role's flair means. -->
<script lang="ts">
  import { BUILTIN_ROLES, POWER_INFO, formatDistance, type JoinPolicy } from '@dogpark/shared';
  import Card from '../../ui/Card.svelte';
  import FlairBadge from '../../ui/FlairBadge.svelte';
  import Icon from '../../icons/Icon.svelte';
  import AreaMap from '../../components/AreaMap.svelte';
  import { areaOf, isFlairColor, parsePowers } from '../../rows.ts';
  import type { GroupView, MapConfig } from '../../types.ts';

  interface Props {
    view: GroupView;
    /** How to draw the area's map; from the signed-in person's `me`. */
    map: MapConfig;
  }

  let { view, map }: Props = $props();
  const g = $derived(view.group);
  const area = $derived(areaOf(g));
  const flairRoles = $derived(view.roles.filter((r) => isFlairColor(r.color) && !r.isBot && r.roleId !== BUILTIN_ROLES.member).sort((a, b) => a.position - b.position));
  const JOIN: Record<JoinPolicy, string> = {
    open: 'Anyone can join.',
    approval: 'People ask to join, and an admin approves them.',
    invite: 'People join when an admin invites them.',
  };
  const created = $derived(new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(g.createdAt));
</script>

<div class="stack">
  <Card>
    <h2 class="section-title">About</h2>
    <p class="desc">{g.description || 'This group has no description yet.'}</p>
  </Card>
  <Card>
    <ul class="facts" role="list">
      <li><Icon name={g.visibility === 'private' ? 'lock' : 'globe'} /> {g.visibility === 'private' ? 'Private: only members see posts, events and channels.' : 'Public: anyone signed in can read posts. Only members post.'}</li>
      <li><Icon name="userPlus" /> {JOIN[g.joinPolicy as JoinPolicy] ?? JOIN.approval}</li>
      <li><Icon name="search" /> {g.listed ? 'Shows up in group search.' : 'Hidden from search. People find it by link.'}</li>
      {#if area}
        <li><Icon name="pin" /> Only people within {formatDistance(area.radiusMeters, area.unit)} of this area can post, comment or send channel messages. Everyone else in the group can read along.</li>
      {/if}
      <li><Icon name="calendar" /> Started {created}.</li>
    </ul>
    {#if area}
      <div class="area"><AreaMap {map} center={area.center} radiusMeters={area.radiusMeters} label="Map of the area whose members can post in {g.name}" height="14rem" /></div>
    {/if}
  </Card>
  {#if flairRoles.length}
    <Card>
      <h2 class="section-title">Roles</h2>
      <ul class="roles" role="list">
        {#each flairRoles as role (role.id)}
          {@const powers = parsePowers(role.powers)}
          <li>
            {#if isFlairColor(role.color)}<FlairBadge name={role.name} color={role.color} emoji={role.emoji} />{/if}
            <span class="muted small">{role.description || (powers.length ? powers.map((p) => POWER_INFO[p].label).join(', ') : 'A member role.')}</span>
          </li>
        {/each}
      </ul>
    </Card>
  {/if}
</div>

<style>
  .area {
    margin-top: var(--space-lg);
  }
  .desc {
    margin-top: var(--space-sm);
    white-space: pre-wrap;
  }
  .facts,
  .roles {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    margin: 0;
  }
  .facts li {
    display: flex;
    gap: var(--space-md);
    align-items: flex-start;
  }
  .facts :global(svg) {
    color: var(--ink-soft);
    margin-top: 2px;
  }
  .roles {
    margin-top: var(--space-md);
  }
  .roles li {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
  }
</style>
