<!--
  Members, for admins: each person with their roles. Tapping one opens a sheet to change roles (only
  the roles the viewer may assign) or remove them from the group.
-->
<script lang="ts">
  import type { GroupAdminData, MemberItem, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import SearchField from '../../ui/SearchField.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Sheet from '../../ui/Sheet.svelte';
  import Chip from '../../ui/Chip.svelte';
  import Button from '../../ui/Button.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import PersonLine from '../../components/PersonLine.svelte';
  import { confirm } from '../../ui/dialogs.ts';
  import { toast, toastError } from '../../ui/toast.ts';
  import { parseStringList } from '../../lib/rows.ts';

  let {
    source,
    onretry,
    onsetroles,
    onremove,
  }: {
    source: Source<GroupAdminData>;
    onretry: () => void;
    onsetroles: (memberDid: string, roles: string[]) => Promise<void>;
    onremove: (memberDid: string) => Promise<void>;
  } = $props();

  let open = $state<MemberItem | null>(null);
  let chosen = $state<string[]>([]);
  let filter = $state('');
  let saving = $state(false);
  let removed = $state<string[]>([]);

  function edit(m: MemberItem) {
    open = m;
    chosen = parseStringList(m.membership.roles);
  }

  async function save() {
    if (!open) return;
    saving = true;
    try {
      await onsetroles(open.user.did, chosen);
      toast(`Roles updated for ${open.user.displayName}`);
      open = null;
    } catch (e) {
      toastError(e);
    } finally {
      saving = false;
    }
  }

  async function remove(m: MemberItem) {
    if (!(await confirm(`Remove ${m.user.displayName}?`, 'They lose access to the group. They can ask to join again unless the group is invite only.', 'Remove'))) return;
    try {
      await onremove(m.user.did);
      removed = [...removed, m.user.did];
      open = null;
      toast(`${m.user.displayName} was removed`);
    } catch (e) {
      toastError(e);
    }
  }
</script>

<Screen title="Members">
  {#snippet headerExtra()}
    <SearchField hint="Filter by name or handle" value={filter} onchange={(v) => (filter = v)} />
  {/snippet}
  <StateView state={$source} skeleton="list" {onretry}>
    {#snippet ready(d: GroupAdminData)}
      {@const q = filter.trim().toLowerCase()}
      {@const list = d.members.filter((m) => !removed.includes(m.user.did) && (!q || m.user.displayName.toLowerCase().includes(q) || m.user.handle.includes(q)))}
      {#if list.length === 0}
        <EmptyState icon="person" title={q ? 'No one matches' : 'No members yet'} body={q ? 'Try part of their name or handle.' : 'Invite people to get the group going.'} />
      {:else}
        <scrollView>
          <stackLayout paddingBottom={24}>
            {#each list as m (m.membership.id)}
              <PersonLine user={m.user} flairs={m.roles} meta={`@${m.user.handle}`} class="row" row={true} onperson={() => edit(m)} />
            {/each}
          </stackLayout>
        </scrollView>
      {/if}
    {/snippet}
  </StateView>
  {#snippet overlay()}
    {#if $source.status === 'ready'}
      <Sheet open={!!open} title={open?.user.displayName ?? ''} onclose={() => (open = null)}>
        {#if open}
          <label text="Roles" class="overline soft" />
          <wrapLayout marginTop={6}>
            {#each $source.value.roles.filter((r) => !r.isBot) as r (r.roleId)}
              <Chip text={`${r.emoji ? `${r.emoji} ` : ''}${r.name}`} on={chosen.includes(r.roleId)} marginRight={8} marginBottom={8}
                ontap={() => (chosen = chosen.includes(r.roleId) ? chosen.filter((x) => x !== r.roleId) : [...chosen, r.roleId])} />
            {/each}
          </wrapLayout>
          <Button text="Save roles" busy={saving} marginTop={12} ontap={save} />
          {#if open.user.did !== $source.value.group.did}
            <Button text="Remove from group" variant="danger" marginTop={8} ontap={() => open && remove(open)} />
          {/if}
        {/if}
      </Sheet>
    {/if}
  {/snippet}
</Screen>
