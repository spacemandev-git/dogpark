<!--
  Create or edit a role, as a modal: name, flair colour and emoji (with a live preview), the five
  powers Dog Park shows admins, and which roles holders of this one may hand out.
-->
<script lang="ts">
  import { FLAIR_COLORS, LIMITS, POWER_INFO, POWERS, type FlairColor, type Power } from '@dogpark/shared';
  import type { RoleRow } from '@dogpark/stdb';
  import type { RoleDraft } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import Field from '../../ui/Field.svelte';
  import Flair from '../../ui/Flair.svelte';
  import Chip from '../../ui/Chip.svelte';
  import SwitchRow from '../../ui/SwitchRow.svelte';
  import Section from '../../ui/Section.svelte';
  import Button from '../../ui/Button.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import { confirm } from '../../ui/dialogs.ts';
  import { flairColor, parsePowers, parseStringList } from '../../lib/rows.ts';

  let {
    role,
    roles,
    onsave,
    ondelete,
    onclose,
  }: {
    role: RoleRow | null;
    /** The group's other roles, for "can assign". */
    roles: RoleRow[];
    onsave: (draft: RoleDraft) => Promise<void>;
    ondelete: (roleId: string) => Promise<void>;
    onclose: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally -- the form starts from the role it was opened with.
  const initial = role;
  let name = $state(initial?.name ?? '');
  let color = $state<FlairColor>((initial && flairColor(initial)) || 'green');
  let emoji = $state(initial?.emoji ?? '');
  let powers = $state<Power[]>(initial ? parsePowers(initial.powers) : []);
  let canAssign = $state<string[]>(initial ? parseStringList(initial.canAssign) : []);
  let saving = $state(false);
  let error = $state('');

  const assignable = $derived(roles.filter((r) => !r.isBot && r.roleId !== initial?.roleId));
  const preview = $derived({ name: name.trim() || 'Role name', color, emoji: emoji.trim() });
  // manageGroup carries the group host's admin permissions, which include member management, so a
  // role with it always has manageMembers too: shown on and locked rather than left misleadingly off.
  const effective = $derived<Power[]>(powers.includes('manageGroup') && !powers.includes('manageMembers') ? [...powers, 'manageMembers'] : powers);
  const locked = (p: Power) => p === 'manageMembers' && powers.includes('manageGroup');

  function togglePower(p: Power, on: boolean) {
    powers = on ? [...new Set([...powers, p])] : powers.filter((x) => x !== p);
  }

  async function save() {
    error = '';
    saving = true;
    try {
      await onsave({ roleId: initial?.roleId, name: name.trim(), color, emoji: preview.emoji, powers: effective, canAssign: effective.includes('manageMembers') ? canAssign : [] });
      onclose();
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not save the role.';
    } finally {
      saving = false;
    }
  }

  async function remove() {
    if (!initial) return;
    if (!(await confirm(`Delete ${initial.name}?`, 'People with this role keep their membership but lose its flair and powers.', 'Delete'))) return;
    try {
      await ondelete(initial.roleId);
      onclose();
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not delete the role.';
    }
  }
</script>

<Screen title={initial ? 'Edit role' : 'New role'} lead="close" onlead={onclose}>
  <scrollView>
    <stackLayout padding="0 16 32 16">
      <stackLayout class="well" padding={16} horizontalAlignment="stretch">
        <label text="Preview" class="overline soft" />
        <Flair role={preview} horizontalAlignment="left" marginTop={8} />
      </stackLayout>
      <Field label="Name" bind:value={name} maxLength={LIMITS.roleNameMax} autocapitalize="words" hint="Trail captain" marginTop={12} />
      <Field label="Emoji (optional)" bind:value={emoji} maxLength={8} hint="🥾" marginTop={12} help="One emoji shown before the name." />

      <Section inset={false} title="Colour" marginTop={16}>
        <wrapLayout>
          {#each FLAIR_COLORS as c (c)}
            <Chip text={c[0]!.toUpperCase() + c.slice(1)} on={color === c} class={`accent-${c}`} marginRight={8} marginBottom={8} ontap={() => (color = c)} />
          {/each}
        </wrapLayout>
      </Section>

      <Section inset={false} title="Powers" marginTop={16}>
        {#each POWERS as p (p)}
          <SwitchRow
            label={POWER_INFO[p].label}
            description={locked(p) ? `${POWER_INFO[p].description} Included with ${POWER_INFO.manageGroup.label}.` : POWER_INFO[p].description}
            checked={effective.includes(p)}
            disabled={locked(p)}
            onchange={(v) => togglePower(p, v)}
          />
        {/each}
      </Section>

      {#if effective.includes('manageMembers') && assignable.length}
        <Section inset={false} title="Roles they can give out" marginTop={16}>
          <wrapLayout>
            {#each assignable as r (r.roleId)}
              <Chip text={r.name} on={canAssign.includes(r.roleId)} marginRight={8} marginBottom={8} ontap={() => (canAssign = canAssign.includes(r.roleId) ? canAssign.filter((x) => x !== r.roleId) : [...canAssign, r.roleId])} />
            {/each}
          </wrapLayout>
        </Section>
      {/if}

      {#if error}<InlineError text={error} marginTop={12} />{/if}
      <Button text={initial ? 'Save role' : 'Create role'} busy={saving} disabled={!name.trim()} marginTop={16} ontap={save} />
      {#if initial}<Button text="Delete role" variant="danger" marginTop={8} ontap={remove} />{/if}
    </stackLayout>
  </scrollView>
</Screen>
