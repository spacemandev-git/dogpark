<!-- A group's Members tab: everyone, a page at a time, with search; "Manage" for those who may. -->
<script lang="ts">
  import { hasPower } from '@dogpark/shared';
  import Button from '#lib/social/ui/Button.svelte';
  import { plural } from '#lib/social/format.ts';
  import { groupPath } from '#lib/social/paths.ts';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';
  import { membersTabData } from '../data.svelte.ts';
  import MemberList from './MemberList.svelte';

  let { params }: PageProps = $props();
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key did}
      {@const list = membersTabData(did)}
      <p class="muted small count">{plural(view.group.memberCount, 'member')}</p>
      <MemberList {list} roles={view.roles}>
        {#snippet toolbar()}
          {#if hasPower(view.powers, 'manageMembers')}<Button href={groupPath(view.group.handle, 'admin/members')} icon="settings">Manage</Button>{/if}
        {/snippet}
      </MemberList>
    {/key}
  {/snippet}
</GroupGate>

<style>
  .count {
    margin: 0 0 var(--space-sm);
  }
</style>
