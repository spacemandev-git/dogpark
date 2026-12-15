<!-- A group's Members tab. -->
<script lang="ts">
  import GroupMembersTab from '#lib/social/screens/group/GroupMembersTab.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';
  import { membersTabData } from '../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key did}
      {@const data = membersTabData(did)}
      <GroupMembersTab {view} {...data} />
    {/key}
  {/snippet}
</GroupGate>
