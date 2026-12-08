<!-- A group's About tab. Everything it shows comes from the group view the frame already loaded. -->
<script lang="ts">
  import { session } from '#lib/data/session.svelte.ts';
  import GroupAboutTab from '#lib/screens/group/GroupAboutTab.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';

  let { params }: PageProps = $props();
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ view })}<GroupAboutTab {view} map={session.viewer!.map} />{/snippet}
</GroupGate>
