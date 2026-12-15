<!--
  Group settings for holders of `manageGroup`: name, description, pictures, privacy, joining, search
  listing, and the posting area (a circle on the map: members whose last location is outside it can
  read but not write).
-->
<script lang="ts">
  import {
    LIMITS,
    fromMeters,
    hasPower,
    normalizeArea,
    toMeters,
    type DistanceUnit,
    type GroupArea,
    type JoinPolicy,
    type LatLng,
    type Visibility,
  } from '@dogpark/shared';
  import Banner from '../../ui/Banner.svelte';
  import Button from '../../ui/Button.svelte';
  import RadioGroup from '../../ui/RadioGroup.svelte';
  import TextArea from '../../ui/TextArea.svelte';
  import TextField from '../../ui/TextField.svelte';
  import Toggle from '../../ui/Toggle.svelte';
  import ConfirmDialog from '../../components/ConfirmDialog.svelte';
  import AreaMap from '../../components/AreaMap.svelte';
  import ImagePicker from '../../components/ImagePicker.svelte';
  import { areaOf } from '../../rows.ts';
  import type { GroupView, Viewer } from '../../types.ts';
  import type { GroupSettingsDraft } from '../drafts.ts';
  import NoPermission from './NoPermission.svelte';

  interface Props {
    view: GroupView;
    viewer: Viewer;
    saving?: boolean;
    error?: string | null;
    onsave: (draft: GroupSettingsDraft) => void;
    ondelete: () => void;
    /** Set when this group is a community's home group: the community's name. It cannot be deleted here. */
    homeOf?: string | null;
  }

  let { view, viewer, saving = false, error = null, onsave, ondelete, homeOf = null }: Props = $props();
  // The form edits a copy; it starts from the group as it is when the screen opens.
  // svelte-ignore state_referenced_locally
  const g = view.group;
  // svelte-ignore state_referenced_locally
  const startArea = areaOf(view.group);
  let name = $state(g.name);
  let description = $state(g.description);
  let visibility = $state<Visibility>(g.visibility === 'private' ? 'private' : 'public');
  let joinPolicy = $state<JoinPolicy>((['open', 'approval', 'invite'] as const).find((p) => p === g.joinPolicy) ?? 'approval');
  let listed = $state(g.listed);
  let avatar = $state<File | null>(null);
  let banner = $state<File | null>(null);
  let areaMode = $state<'everyone' | 'area'>(startArea ? 'area' : 'everyone');
  let center = $state<LatLng | null>(startArea?.center ?? null);
  let unit = $state<DistanceUnit>(startArea?.unit ?? 'mi');
  let radiusText = $state(String(startArea ? fromMeters(startArea.radiusMeters, startArea.unit) : 5));
  let confirmDelete = $state(false);

  /** The radius in meters, or null while the field does not hold a number. */
  const radiusMeters = $derived.by(() => {
    const value = Number(radiusText.trim().replace(',', '.'));
    return radiusText.trim() && Number.isFinite(value) ? toMeters(value, unit) : null;
  });

  /** The area to save, or why it cannot be saved yet. */
  const checked = $derived.by((): { area: GroupArea | null; problem: string | null } => {
    if (areaMode === 'everyone') return { area: null, problem: null };
    if (radiusMeters === null) return { area: null, problem: 'Enter the radius as a number, like 5 or 2.5.' };
    try {
      return { area: normalizeArea({ center, radiusMeters, unit }), problem: null };
    } catch (problem) {
      return { area: null, problem: problem instanceof Error ? `${problem.message}.` : 'That area is not valid.' };
    }
  });
  const areaProblem = $derived(checked.problem);

  /** Switching units keeps the same circle and shows its size in the new unit. */
  function changeUnit(next: DistanceUnit) {
    if (next === unit) return;
    if (radiusMeters !== null) radiusText = String(fromMeters(radiusMeters, next));
    unit = next;
  }
</script>

{#if !hasPower(view.powers, 'manageGroup')}
  <NoPermission power="manageGroup" />
{:else}
  <form
    class="stack"
    onsubmit={(e) => {
      e.preventDefault();
      if (areaProblem || !name.trim()) return;
      onsave({ name: name.trim(), description: description.trim(), visibility, joinPolicy, listed, avatar, banner, area: checked.area });
    }}
  >
    <section class="card stack" aria-labelledby="s-profile">
      <h2 id="s-profile" class="section-title">Profile</h2>
      <TextField label="Group name" bind:value={name} maxlength={LIMITS.groupNameMax} error={!name.trim() ? 'The group needs a name.' : null} />
      <TextArea label="Description" bind:value={description} maxlength={LIMITS.groupDescriptionMax} rows={4} />
      <div class="pictures">
        <ImagePicker label="Group picture" shape="square" bind:file={avatar} currentUrl={g.avatarUrl} />
        <ImagePicker label="Banner" shape="wide" bind:file={banner} currentUrl={g.bannerUrl} />
      </div>
    </section>

    <section class="card stack" aria-labelledby="s-access">
      <h2 id="s-access" class="section-title">Access</h2>
      <RadioGroup
        legend="Who can see posts"
        bind:value={visibility}
        columns={2}
        options={[
          { value: 'public', label: 'Public', description: 'Anyone signed in can read posts.', icon: 'globe' },
          { value: 'private', label: 'Private', description: 'Only members see anything.', icon: 'lock' },
        ]}
      />
      <RadioGroup
        legend="Who can join"
        bind:value={joinPolicy}
        columns={3}
        options={[
          { value: 'open', label: 'Anyone' },
          { value: 'approval', label: 'By approval' },
          { value: 'invite', label: 'Invite only' },
        ]}
      />
      <Toggle label="Show in search" description="Turn off to share the group only by link." bind:checked={listed} />
    </section>

    <section class="card stack" aria-labelledby="s-area">
      <h2 id="s-area" class="section-title">Who can post</h2>
      <p class="muted small">
        Limit a group to people nearby. Members outside the area can still read everything, but they cannot post, comment or send
        messages in channels. It uses the last location each member shared, which nobody else sees. People with the
        Manage group power can always post.
      </p>
      <RadioGroup
        legend="Who can post"
        bind:value={areaMode}
        options={[
          { value: 'everyone', label: 'Every member', description: 'Anyone in the group can post, comment and chat in channels.', icon: 'groups' },
          { value: 'area', label: 'Members within an area', description: 'Only members whose last location is inside the circle can write.', icon: 'pin' },
        ]}
      />
      {#if areaMode === 'area'}
        <AreaMap map={viewer.map} bind:center radiusMeters={radiusMeters ?? 0} start={viewer.location} editable label="Pick the centre of the area" />
        <div class="radius">
          <TextField label="Radius" bind:value={radiusText} inputmode="decimal" autocomplete="off" />
          <RadioGroup legend="Unit" value={unit} columns={2} onchange={changeUnit} options={[{ value: 'mi', label: 'Miles' }, { value: 'km', label: 'Kilometers' }]} />
        </div>
        {#if areaProblem}<Banner tone="warning">{areaProblem}</Banner>{/if}
      {/if}
    </section>

    {#if error}<Banner tone="danger">{error}</Banner>{/if}
    <div class="row end"><Button type="submit" variant="primary" loading={saving} disabled={!!areaProblem}>Save changes</Button></div>

    {#if homeOf}
      <section class="card stack" aria-labelledby="s-danger">
        <h2 id="s-danger" class="section-title">Deleting this group</h2>
        <p class="small">{g.name} is {homeOf}’s home group: its members are {homeOf}’s members. It cannot be deleted while {homeOf} exists.</p>
      </section>
    {:else}
      <section class="card danger stack" aria-labelledby="s-danger">
        <h2 id="s-danger" class="section-title">Delete group</h2>
        <p class="small">Deletes the group for everyone, with its posts, events and channels. Members' own copies of what they wrote stay in their accounts.</p>
        <div><Button variant="danger" icon="trash" onclick={() => (confirmDelete = true)}>Delete group</Button></div>
      </section>
    {/if}
  </form>

  <ConfirmDialog bind:open={confirmDelete} title="Delete {g.name}?" body="This cannot be undone. Every member loses access to the group's posts, events and channels." confirmLabel="Delete group" onconfirm={ondelete} />
{/if}

<style>
  .card {
    padding: var(--space-xl);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .card.danger {
    border-color: var(--danger);
  }
  .pictures {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: var(--space-lg);
  }
  @media (max-width: 520px) {
    .pictures {
      grid-template-columns: 1fr;
    }
  }
  .radius {
    display: grid;
    grid-template-columns: minmax(8rem, 12rem) 1fr;
    gap: var(--space-lg);
    align-items: start;
  }
  @media (max-width: 520px) {
    .radius {
      grid-template-columns: 1fr;
    }
  }
  .end {
    justify-content: flex-end;
  }
</style>
