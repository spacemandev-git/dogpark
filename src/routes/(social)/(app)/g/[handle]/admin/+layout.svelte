<!-- A group's admin area: the section tabs around whichever section is open. -->
<script lang="ts">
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
  // Route ids look like /(app)/g/[handle]/admin/<section>/...
  const section = $derived.by((): Section => {
    const seg = page.route.id?.split('/')[5];
    return SECTIONS.find((s) => s === seg) ?? 'settings';
  });
</script>

<svelte:head><title>Manage {current.state === 'ready' ? current.view.group.name : 'group'} · Dog Park</title></svelte:head>
<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key did}
      {@const counts = adminFrameData(did, () => view)}
      <AdminFrame {view} {section} {...counts}>{@render section_()}</AdminFrame>
    {/key}
  {/snippet}
</GroupGate>
