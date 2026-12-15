<!-- Admin: every member at any size, found by search, with the roles the viewer may give and removal. -->
<script lang="ts">
  import { BUILTIN_ROLES, hasPower } from '@dogpark/shared';
  import type { RoleRow } from '@dogpark/index';
  import Button from '#lib/social/ui/Button.svelte';
  import Checkbox from '#lib/social/ui/Checkbox.svelte';
  import Menu from '#lib/social/ui/Menu.svelte';
  import Modal from '#lib/social/ui/Modal.svelte';
  import ConfirmDialog from '#lib/social/components/ConfirmDialog.svelte';
  import NoPermission from '#lib/social/screens/admin/NoPermission.svelte';
  import { fullDateTime, relativeTime } from '#lib/social/format.ts';
  import { groupPath } from '#lib/social/paths.ts';
  import { memberRoleIds, parseStringList } from '#lib/social/rows.ts';
  import type { GroupView, MemberView } from '#lib/social/types.ts';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';
  import MemberList from '../../(tabs)/members/MemberList.svelte';
  import { membersData } from '../data.svelte.ts';

  let { params }: PageProps = $props();
  let editing = $state<MemberView | null>(null);
  let editRoles = $state<string[]>([]);
  let rolesOpen = $state(false);
  let removing = $state<MemberView | null>(null);
  let removeOpen = $state(false);

  /** Roles the viewer may hand out: the union of `canAssign` over their roles; admins may assign all. */
  function assignable(view: GroupView): RoleRow[] {
    const ids = new Set<string>();
    for (const r of view.roles) if (view.roleIds.includes(r.roleId)) for (const id of parseStringList(r.canAssign)) ids.add(id);
    const all = ids.has('*') || view.roleIds.includes(BUILTIN_ROLES.admin);
    return view.roles.filter((r) => !r.isBot && r.roleId !== BUILTIN_ROLES.member && (all || ids.has(r.roleId))).sort((a, b) => a.position - b.position);
  }
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#if !hasPower(view.powers, 'manageMembers')}
      <NoPermission power="manageMembers" />
    {:else}
      {#key did}
        {@const data = membersData(did)}
        {@const canAssign = assignable(view)}
        <MemberList list={data.list} roles={view.roles}>
          {#snippet toolbar()}
            <Button icon="userPlus" href={groupPath(view.group.handle, 'admin/invites')}>Invite</Button>
          {/snippet}
          {#snippet detail(m)}
            <span class="muted small" title={fullDateTime(m.membership.joinedAt)}>Joined {relativeTime(m.membership.joinedAt, data.now)}</span>
          {/snippet}
          {#snippet actions(m)}
            {#if m.user.did !== data.viewerDid}
              <Menu
                label="Options for {m.user.displayName}"
                items={[
                  {
                    label: 'Change roles',
                    icon: 'shield',
                    onselect: () => {
                      editing = m;
                      editRoles = memberRoleIds(m.membership);
                      rolesOpen = true;
                    },
                  },
                  {
                    label: 'Remove from group',
                    icon: 'userMinus',
                    danger: true,
                    onselect: () => {
                      removing = m;
                      removeOpen = true;
                    },
                  },
                ]}
              />
            {:else}
              <span class="you">You</span>
            {/if}
          {/snippet}
        </MemberList>

        <Modal bind:open={rolesOpen} title="Roles for {editing?.user.displayName ?? ''}" description="You can give and take away the roles your own roles allow.">
          {#if canAssign.length === 0}
            <p>Your roles don't let you assign any roles.</p>
          {:else}
            {#each canAssign as role (role.id)}
              <Checkbox
                label={role.name}
                description={role.description}
                checked={editRoles.includes(role.roleId)}
                onchange={(on) => (editRoles = on ? [...editRoles, role.roleId] : editRoles.filter((r) => r !== role.roleId))}
              />
            {/each}
          {/if}
          {#snippet footer()}
            <Button variant="ghost" onclick={() => (rolesOpen = false)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={canAssign.length === 0}
              onclick={() => {
                if (editing) data.onsetroles(editing.user.did, editRoles);
                rolesOpen = false;
              }}>Save roles</Button
            >
          {/snippet}
        </Modal>

        <ConfirmDialog
          bind:open={removeOpen}
          title="Remove {removing?.user.displayName ?? 'this member'}?"
          body="They lose access to members-only posts, events and channels. They can ask to join again unless the group is invite only."
          confirmLabel="Remove member"
          onconfirm={() => removing && data.onremove(removing.user.did)}
        />
      {/key}
    {/if}
  {/snippet}
</GroupGate>

<style>
  .you {
    font-size: var(--text-sm);
    color: var(--ink-soft);
    font-weight: var(--weight-bold);
    padding: 0 var(--space-md);
  }
</style>
