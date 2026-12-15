<!-- A group's admin area: the section tabs around whichever section is open. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import { page } from '$app/state';
  import AdminFrame from '#lib/social/screens/admin/AdminFrame.svelte';
  import type { LayoutProps } from './$types';
  import GroupGate from '../GroupGate.svelte';
  import { groupPage } from '../data.svelte.ts';
  import { adminFrameData } from './data.svelte.ts';

  let { params, children: section_ }: LayoutProps = $props();
  const current = $derived(groupPage(params.handle));
  const SECTIONS = ['settings', 'roles', 'members', 'requests', 'invites', 'moderation'] as const;
  type Section = (typeof SECTIONS)[number];
  // Route ids look like /(social)/(app)/g/[handle]/admin/<section>/...: the segment after `admin`.
  const section = $derived.by((): Section => {
    const parts = page.route.id?.split('/') ?? [];
    const seg = parts[parts.indexOf('admin') + 1];
    return SECTIONS.find((s) => s === seg) ?? 'settings';
  });
</script>

<svelte:head><title>{titled(`Manage ${current.state === 'ready' ? current.view.group.name : 'group'}`)}</title></svelte:head>
<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key did}
      {@const counts = adminFrameData(did, () => view)}
      <AdminFrame {view} {section} {...counts}>{@render section_()}</AdminFrame>
    {/key}
  {/snippet}
</GroupGate>
