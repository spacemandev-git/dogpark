<!-- A group's Channels tab. -->
<script lang="ts">
  import GroupChannelsTab from '#lib/social/screens/group/GroupChannelsTab.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';
  import { channelsTabData } from '../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key did}
      {@const data = channelsTabData(did)}
      <GroupChannelsTab {view} {...data} />
    {/key}
  {/snippet}
</GroupGate>
