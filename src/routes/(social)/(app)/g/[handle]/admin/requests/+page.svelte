<!-- Admin: join requests. -->
<script lang="ts">
  import JoinRequestsScreen from '#lib/social/screens/admin/JoinRequestsScreen.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';
  import { requestsData } from '../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key did}
      {@const data = requestsData(did)}
      <JoinRequestsScreen {view} {...data} />
    {/key}
  {/snippet}
</GroupGate>
