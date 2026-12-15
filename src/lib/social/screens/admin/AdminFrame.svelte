<!-- The frame of a group's admin area: back to the group, and the sections the viewer's powers open. -->
<script lang="ts">
  import { hasPower, type Power } from '@dogpark/shared';
  import type { Snippet } from 'svelte';
  import Tabs from '../../ui/Tabs.svelte';
  import PageHeader from '../../components/PageHeader.svelte';
  import { groupPath } from '../../paths.ts';
  import type { GroupView } from '../../types.ts';

  interface Props {
    view: GroupView;
    section: 'settings' | 'roles' | 'members' | 'requests' | 'invites' | 'moderation';
    requestCount?: number;
    reportCount?: number;
    children: Snippet;
  }

  let { view, section, requestCount = 0, reportCount = 0, children }: Props = $props();
  const base = $derived(groupPath(view.group.handle, 'admin'));
  const SECTIONS: { id: Props['section']; label: string; power: Power }[] = [
    { id: 'settings', label: 'Settings', power: 'manageGroup' },
    { id: 'roles', label: 'Roles', power: 'manageGroup' },
    { id: 'members', label: 'Members', power: 'manageMembers' },
    { id: 'requests', label: 'Requests', power: 'manageMembers' },
    { id: 'invites', label: 'Invites', power: 'manageMembers' },
    { id: 'moderation', label: 'Moderation', power: 'moderate' },
  ];
  const items = $derived(
    SECTIONS.filter((s) => hasPower(view.powers, s.power) || s.id === section).map((s) => ({
      id: s.id,
      label: s.label,
      href: `${base}/${s.id}`,
      count: s.id === 'requests' ? requestCount : s.id === 'moderation' ? reportCount : undefined,
    })),
  );
</script>

<PageHeader title="Manage group" subtitle={view.group.name} back={{ href: groupPath(view.group.handle), label: `Back to ${view.group.name}` }} />
<Tabs label="Admin sections" {items} active={section} />
<div class="body">{@render children()}</div>

<style>
  .body {
    margin-top: var(--space-xl);
  }
</style>
