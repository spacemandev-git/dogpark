<!--
  The admin area's menu. Each entry appears only if the viewer's roles carry the power it needs,
  since the group host refuses the writes otherwise.
-->
<script lang="ts">
  import type { AdminPage, GroupAdminData, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import ListRow from '../../ui/ListRow.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';


  let { source, onretry, onopen }: { source: Source<GroupAdminData>; onretry: () => void; onopen: (page: AdminPage) => void } = $props();
</script>

<Screen title="Manage group" subtitle={$source.status === 'ready' ? $source.value.group.name : ''}>
  <StateView state={$source} skeleton="list" {onretry}>
    {#snippet ready(d: GroupAdminData)}
      {@const has = (p: string) => d.viewer.powers.includes(p as never)}
      <scrollView>
        <stackLayout paddingBottom={24}>
          {#if d.viewer.powers.length === 0}
            <EmptyState icon="lock" title="No admin powers" body="Your roles in this group do not include any admin powers. An admin can give you some." />
          {/if}
          {#if has('manageGroup')}
            <ListRow title="Group settings" subtitle="Name, description, privacy, joining, who can post" icon="settings" chevron={true} ontap={() => onopen('settings')} />
            <ListRow title="Roles and flair" subtitle={`${d.roles.filter((r) => !r.isBot).length} roles`} icon="badge" chevron={true} ontap={() => onopen('roles')} />
          {/if}
          {#if has('manageMembers') || has('moderate')}
            <ListRow title="Members" subtitle="Assign roles, remove people" icon="manageAccounts" chevron={true} ontap={() => onopen('members')} />
          {/if}
          {#if has('manageMembers')}
            <ListRow title="Join requests" subtitle={d.joinRequests.length ? `${d.joinRequests.length} waiting` : 'None waiting'} icon="howToReg" badge={d.joinRequests.length} chevron={true} ontap={() => onopen('requests')} />
            <ListRow title="Invites" subtitle={d.invites.length ? `${d.invites.length} pending` : 'Invite people by handle'} icon="personAdd" chevron={true} ontap={() => onopen('invites')} />
          {/if}
          {#if has('moderate')}
            <ListRow title="Moderation" subtitle={`${d.modQueue.filter((m) => m.status === 'open').length} open reports`} icon="flag" badge={d.modQueue.filter((m) => m.status === 'open').length} chevron={true} ontap={() => onopen('moderation')} />
          {/if}
        </stackLayout>
      </scrollView>
    {/snippet}
  </StateView>
</Screen>
