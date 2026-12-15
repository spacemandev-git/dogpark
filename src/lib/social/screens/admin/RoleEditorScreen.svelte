<!--
  Create or edit a role: its name, flair colour and emoji, the five powers, and which roles its
  holders may assign. Built-in roles keep their name.
-->
<script lang="ts">
  import { BUILTIN_ROLES, FLAIR_COLORS, LIMITS, POWERS, POWER_INFO, hasPower, roleIdFromName, type FlairColor, type Power } from '@dogpark/shared';
  import type { RoleRow } from '@dogpark/index';
  import Banner from '../../ui/Banner.svelte';
  import Button from '../../ui/Button.svelte';
  import Checkbox from '../../ui/Checkbox.svelte';
  import FlairBadge from '../../ui/FlairBadge.svelte';
  import TextArea from '../../ui/TextArea.svelte';
  import TextField from '../../ui/TextField.svelte';
  import Toggle from '../../ui/Toggle.svelte';
  import ConfirmDialog from '../../components/ConfirmDialog.svelte';
  import PageHeader from '../../components/PageHeader.svelte';
  import { groupPath } from '../../paths.ts';
  import { isFlairColor, parsePowers, parseStringList } from '../../rows.ts';
  import type { GroupView } from '../../types.ts';
  import type { RoleDraft } from '../drafts.ts';
  import NoPermission from './NoPermission.svelte';

  interface Props {
    view: GroupView;
    /** Absent when creating a role. */
    role?: RoleRow;
    saving?: boolean;
    error?: string | null;
    onsave: (draft: RoleDraft) => void;
    ondelete?: () => void;
  }

  let { view, role, saving = false, error = null, onsave, ondelete }: Props = $props();
  // svelte-ignore state_referenced_locally
  const start = role;
  let name = $state(start?.name ?? '');
  let description = $state(start?.description ?? '');
  let color = $state<FlairColor>(start && isFlairColor(start.color) ? start.color : 'lavender');
  let emoji = $state(start?.emoji ?? '');
  let powers = $state<Power[]>(start ? parsePowers(start.powers) : []);
  let canAssign = $state<string[]>(start ? parseStringList(start.canAssign) : []);
  let confirmDelete = $state(false);
  const builtin = $derived(!!role && (role.roleId === BUILTIN_ROLES.admin || role.roleId === BUILTIN_ROLES.member));
  const others = $derived(view.roles.filter((r) => !r.isBot && r.roleId !== role?.roleId).sort((a, b) => a.position - b.position));
  const newId = $derived(role ? role.roleId : roleIdFromName(name));
  const nameError = $derived(name && !newId ? 'Use at least three letters.' : null);
  const COLOR_LABEL: Record<FlairColor, string> = { green: 'Green', lavender: 'Lavender', peach: 'Peach', sky: 'Sky', butter: 'Butter', rose: 'Rose', mint: 'Mint', slate: 'Slate' };
  const back = $derived(groupPath(view.group.handle, 'admin/roles'));

  // The group host's admin permission set includes member management, so `manageGroup` brings
  // `manageMembers` with it: shown on and locked, and always saved with it.
  const implied = (p: Power) => p === 'manageMembers' && powers.includes('manageGroup');
  const effective = $derived(powers.includes('manageGroup') ? [...new Set<Power>([...powers, 'manageMembers'])] : powers);

  function togglePower(power: Power, on: boolean) {
    powers = on ? [...new Set([...powers, power])] : powers.filter((p) => p !== power);
  }
  function toggleAssign(id: string, on: boolean) {
    canAssign = on ? [...new Set([...canAssign.filter((x) => x !== '*'), id])] : canAssign.filter((x) => x !== id && x !== '*');
  }
</script>

<PageHeader level={2} title={role ? `Edit ${role.name}` : 'New role'} back={{ href: back, label: 'Back to roles' }} />

{#if !hasPower(view.powers, 'manageGroup')}
  <NoPermission power="manageGroup" />
{:else}
  <form
    class="stack"
    onsubmit={(e) => {
      e.preventDefault();
      if (!name.trim() || !newId) return;
      onsave({ roleId: role?.roleId, name: name.trim(), description: description.trim(), color, emoji: emoji.trim(), powers: effective, canAssign });
    }}
  >
    <section class="card stack" aria-labelledby="r-look">
      <h3 id="r-look" class="section-title">Name and flair</h3>
      <div class="preview" aria-live="polite">
        <span class="muted small">Preview</span>
        <span class="sample"><strong>Maya Okafor</strong> <FlairBadge name={name || 'Role name'} {color} {emoji} /></span>
      </div>
      <TextField label="Role name" bind:value={name} maxlength={LIMITS.roleNameMax} disabled={builtin} error={nameError} hint={builtin ? 'Built-in roles keep their name.' : undefined} />
      <TextArea label="What this role is for (optional)" bind:value={description} rows={2} maxlength={LIMITS.roleDescriptionMax} />
      <fieldset class="colors">
        <legend>Flair colour</legend>
        <div class="swatches">
          {#each FLAIR_COLORS as c (c)}
            <label class={['swatch', { selected: color === c }]} style:background="var(--accent-{c}-fill)" style:color="var(--accent-{c}-ink)">
              <input type="radio" name="flair-color" value={c} bind:group={color} />
              {COLOR_LABEL[c]}
            </label>
          {/each}
        </div>
      </fieldset>
      <TextField label="Emoji (optional)" bind:value={emoji} maxlength={8} hint="One emoji shown before the role name." />
    </section>

    {#if role?.roleId !== BUILTIN_ROLES.member}
      <section class="card stack" aria-labelledby="r-powers">
        <h3 id="r-powers" class="section-title">Powers</h3>
        {#each POWERS as power (power)}
          <Toggle
            label={POWER_INFO[power].label}
            description={implied(power) ? `${POWER_INFO[power].description} Included with ${POWER_INFO.manageGroup.label.toLowerCase()}.` : POWER_INFO[power].description}
            checked={effective.includes(power)}
            disabled={implied(power)}
            onchange={(on) => togglePower(power, on)}
          />
        {/each}
      </section>
    {/if}

    {#if effective.includes('manageMembers')}
      <section class="card stack" aria-labelledby="r-assign" style:--gap="var(--space-xs)">
        <h3 id="r-assign" class="section-title">Roles they can give and take away</h3>
        <p class="muted small">People with this role can assign these roles to members.</p>
        {#each others as other (other.id)}
          <Checkbox label={other.name} checked={canAssign.includes('*') || canAssign.includes(other.roleId)} onchange={(on) => toggleAssign(other.roleId, on)} />
        {/each}
      </section>
    {/if}

    {#if error}<Banner tone="danger">{error}</Banner>{/if}
    <div class="row actions">
      {#if role && !builtin && ondelete}<Button variant="danger" icon="trash" onclick={() => (confirmDelete = true)}>Delete role</Button>{/if}
      <span class="spacer"></span>
      <Button href={back} variant="ghost">Cancel</Button>
      <Button type="submit" variant="primary" loading={saving} disabled={!name.trim() || !newId}>{role ? 'Save role' : 'Create role'}</Button>
    </div>
  </form>
  {#if role && ondelete}
    <ConfirmDialog bind:open={confirmDelete} title="Delete the {role.name} role?" body="Members who hold it keep their membership but lose its powers and flair." confirmLabel="Delete role" onconfirm={ondelete} />
  {/if}
{/if}

<style>
  .card {
    padding: var(--space-xl);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .preview {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    padding: var(--space-md);
    border-radius: var(--radius-md);
    background: var(--surface-alt);
  }
  .sample {
    display: flex;
    gap: var(--space-sm);
    align-items: center;
    flex-wrap: wrap;
  }
  .colors {
    border: 0;
    padding: 0;
    margin: 0;
  }
  legend {
    font-weight: var(--weight-semibold);
    font-size: var(--text-sm);
    margin-bottom: var(--space-sm);
  }
  .swatches {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
    gap: var(--space-sm);
  }
  .swatch {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 44px;
    border-radius: var(--radius-md);
    font-weight: var(--weight-bold);
    font-size: var(--text-sm);
    cursor: pointer;
    border: 2px solid transparent;
  }
  .swatch.selected {
    border-color: currentColor;
  }
  .swatch.selected::after {
    content: '✓';
    margin-left: 6px;
  }
  .swatch input {
    position: absolute;
    opacity: 0;
    inset: 0;
    margin: 0;
    cursor: pointer;
  }
  .swatch:has(input:focus-visible) {
    outline: 3px solid var(--focus);
    outline-offset: 2px;
  }
  .actions {
    flex-wrap: wrap;
  }
  .spacer {
    flex: 1;
  }
</style>
