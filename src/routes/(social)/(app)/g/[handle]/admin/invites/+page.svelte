<!-- Admin: invitations. -->
<script lang="ts">
  import InvitesScreen from '#lib/social/screens/admin/InvitesScreen.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';
  import { invitesData } from '../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key did}
      {@const data = invitesData(did)}
      <InvitesScreen {view} {...data} />
    {/key}
  {/snippet}
</GroupGate>
