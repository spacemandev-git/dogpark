<!-- Admin: create (roleId "new") or edit one role. -->
<script lang="ts">
  import RoleEditorScreen from '#lib/social/screens/admin/RoleEditorScreen.svelte';
  import EmptyState from '#lib/social/ui/EmptyState.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../../GroupGate.svelte';
  import { roleEditorData } from '../../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key `${did}/${params.roleId}`}
      {@const data = roleEditorData(did, () => view.group.handle, params.roleId)}
      {#if !data.found}
        <EmptyState icon="shield" title="Role not found" body="It may have been deleted." />
      {:else if params.roleId === 'new' || data.role}
        <RoleEditorScreen {view} role={data.role} saving={data.saving} error={data.error} onsave={data.onsave} ondelete={data.role ? data.ondelete : undefined} />
      {/if}
    {/key}
  {/snippet}
</GroupGate>
