<!-- Admin: members, their roles, removal. -->
<script lang="ts">
  import AdminMembersScreen from '#lib/social/screens/admin/AdminMembersScreen.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';
  import { membersData } from '../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key did}
      {@const data = membersData(did)}
      <AdminMembersScreen {view} {...data} />
    {/key}
  {/snippet}
</GroupGate>
