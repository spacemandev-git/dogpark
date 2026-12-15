<!-- A group's Posts tab. -->
<script lang="ts">
  import GroupPostsTab from '#lib/social/screens/group/GroupPostsTab.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../GroupGate.svelte';
  import { postsTabData } from './data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key did}
      {@const data = postsTabData(did)}
      <GroupPostsTab {view} {...data} />
    {/key}
  {/snippet}
</GroupGate>
