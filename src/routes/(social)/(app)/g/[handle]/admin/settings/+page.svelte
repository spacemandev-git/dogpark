<!-- Admin: group settings, posting area, delete. -->
<script lang="ts">
  import { currentCommunity } from '#lib/social/community.svelte.ts';
  import { session } from '#lib/social/data/session.svelte.ts';
  import AdminSettingsScreen from '#lib/social/screens/admin/AdminSettingsScreen.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';
  import { settingsData } from '../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key did}
      {@const data = settingsData(did, () => view)}
      <AdminSettingsScreen {view} viewer={session.viewer!} {...data} homeOf={currentCommunity()?.homeGroupDid === did ? currentCommunity()!.name : null} />
    {/key}
  {/snippet}
</GroupGate>
