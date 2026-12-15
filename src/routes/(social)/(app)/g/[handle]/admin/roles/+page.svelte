<!-- Admin: roles and their powers. -->
<script lang="ts">
  import AdminRolesScreen from '#lib/social/screens/admin/AdminRolesScreen.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';
  import { rolesData } from '../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key did}
      {@const data = rolesData(did)}
      <AdminRolesScreen {view} {...data} />
    {/key}
  {/snippet}
</GroupGate>
