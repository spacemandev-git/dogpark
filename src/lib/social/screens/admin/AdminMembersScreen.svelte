<!-- Members for holders of `manageMembers`: assign the roles they're allowed to, or remove someone. -->
<script lang="ts">
  import { BUILTIN_ROLES, hasPower } from '@dogpark/shared';
  import type { RoleRow } from '@dogpark/index';
  import Avatar from '../../ui/Avatar.svelte';
  import Button from '../../ui/Button.svelte';
  import Checkbox from '../../ui/Checkbox.svelte';
  import Menu from '../../ui/Menu.svelte';
  import Modal from '../../ui/Modal.svelte';
  import TextField from '../../ui/TextField.svelte';
  import ConfirmDialog from '../../components/ConfirmDialog.svelte';
  import PersonName from '../../components/PersonName.svelte';
  import { fullDateTime, relativeTime } from '../../format.ts';
  import { groupPath, profilePath } from '../../paths.ts';
  import { flairsFor, memberRoleIds, parseStringList } from '../../rows.ts';
  import type { GroupView, MemberView } from '../../types.ts';
  import NoPermission from './NoPermission.svelte';

  interface Props {
    view: GroupView;
    members: readonly MemberView[];
    viewerDid: string;
    now?: number;
    onsetroles: (memberDid: string, roles: string[]) => void;
    onremove: (memberDid: string) => void;
  }

  let { view, members, viewerDid, now, onsetroles, onremove }: Props = $props();
  let filter = $state('');
  let editing = $state<MemberView | null>(null);
  let editRoles = $state<string[]>([]);
  let rolesOpen = $state(false);
  let removing = $state<MemberView | null>(null);
  let removeOpen = $state(false);

  /** Roles the viewer may hand out: the union of `canAssign` over their roles; admins may assign all. */
  const assignable = $derived.by<RoleRow[]>(() => {
    const ids = new Set<string>();
    for (const r of view.roles) if (view.roleIds.includes(r.roleId)) for (const id of parseStringList(r.canAssign)) ids.add(id);
    const all = ids.has('*') || view.roleIds.includes(BUILTIN_ROLES.admin);
    return view.roles.filter((r) => !r.isBot && r.roleId !== BUILTIN_ROLES.member && (all || ids.has(r.roleId))).sort((a, b) => a.position - b.position);
  });
  const shown = $derived(members.filter((m) => !filter.trim() || `${m.user.displayName} ${m.user.handle}`.toLowerCase().includes(filter.trim().toLowerCase())));
</script>

{#if !hasPower(view.powers, 'manageMembers')}
  <NoPermission power="manageMembers" />
{:else}
  <div class="stack">
    <div class="bar">
      <TextField label="Find a member" hideLabel icon="search" type="search" placeholder="Find a member" bind:value={filter} />
      <Button icon="userPlus" href={groupPath(view.group.handle, 'admin/invites')}>Invite</Button>
    </div>
    <ul class="list" role="list">
      {#each shown as m (m.user.did)}
        <li class="member">
          <Avatar name={m.user.displayName} seed={m.user.did} src={m.user.avatarUrl} size={44} href={profilePath(m.user.handle)} />
          <div class="who">
            <PersonName user={m.user} flairs={flairsFor(memberRoleIds(m.membership), view.roles)} showHandle maxFlairs={3} />
            <span class="muted small" title={fullDateTime(m.membership.joinedAt)}>Joined {relativeTime(m.membership.joinedAt, now)}</span>
          </div>
          {#if m.user.did !== viewerDid}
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
        </li>
      {/each}
    </ul>
  </div>

  <Modal bind:open={rolesOpen} title="Roles for {editing?.user.displayName ?? ''}" description="You can give and take away the roles your own roles allow.">
    {#if assignable.length === 0}
      <p>Your roles don't let you assign any roles.</p>
    {:else}
      {#each assignable as role (role.id)}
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
        disabled={assignable.length === 0}
        onclick={() => {
          if (editing) onsetroles(editing.user.did, editRoles);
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
    onconfirm={() => removing && onremove(removing.user.did)}
  />
{/if}

<style>
  .bar {
    display: flex;
    gap: var(--space-sm);
    align-items: flex-end;
  }
  .bar > :global(.field) {
    flex: 1;
  }
  .list {
    margin: 0;
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .member {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-md) var(--space-lg);
  }
  .member + .member {
    border-top: 1px solid var(--line);
  }
  .who {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .you {
    font-size: var(--text-sm);
    color: var(--ink-soft);
    font-weight: var(--weight-bold);
    padding: 0 var(--space-md);
  }
</style>
