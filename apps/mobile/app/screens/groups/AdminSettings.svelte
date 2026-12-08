<!--
  Group settings: name, description, visibility, join policy, listing, and who can post: everyone,
  or people within an area (a centre picked on the map and a radius in miles or kilometres). The
  area is checked with the same `normalizeArea` the API uses.
-->
<script lang="ts">
  import { formatDistance, fromMeters, LIMITS, normalizeArea, toMeters, type DistanceUnit, type GroupArea, type JoinPolicy, type LatLng, type Visibility } from '@dogpark/shared';
  import type { GroupAdminData, GroupDraft, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Field from '../../ui/Field.svelte';
  import Segmented from '../../ui/Segmented.svelte';
  import SwitchRow from '../../ui/SwitchRow.svelte';
  import Section from '../../ui/Section.svelte';
  import Button from '../../ui/Button.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import AreaMap from '../../components/AreaMap.svelte';
  import { toast } from '../../ui/toast.ts';
  import { explainLocationFailure } from '../../ui/location.ts';

  let {
    source,
    onretry,
    onsave,
    onlocate,
    onopensettings,
  }: {
    source: Source<GroupAdminData>;
    onretry: () => void;
    onsave: (patch: Partial<GroupDraft> & { area?: GroupArea | null }) => Promise<void>;
    /** Where the phone is, for "Use my location" on the map; not recorded anywhere. */
    onlocate: () => Promise<LatLng | 'denied' | 'unavailable'>;
    onopensettings: () => void;
  } = $props();

  const VIS: Visibility[] = ['public', 'private'];
  const POLICY: JoinPolicy[] = ['open', 'approval', 'invite'];
  const UNITS: DistanceUnit[] = ['mi', 'km'];
  /** With no area and no location of the admin's to start from, the picker shows most of the world. */
  const WORLD: LatLng = { latitude: 20, longitude: 0 };

  // Edits start from the loaded values once, then belong to the form.
  let form = $state<{ name: string; description: string; vis: number; policy: number; listed: boolean; mode: number; center: LatLng; radius: string; unit: number } | null>(null);
  /** Undefined: fit the map to the area. A number: start there (zoomed out, with nowhere better to start). */
  let startZoom = $state<number | undefined>(undefined);
  let saving = $state(false);
  let error = $state('');

  $effect(() => {
    if (form || $source.status !== 'ready') return;
    const d = $source.value;
    const area = d.area;
    const unit: DistanceUnit = area?.unit ?? 'mi';
    form = {
      name: d.group.name,
      description: d.group.description,
      vis: Math.max(0, VIS.indexOf(d.group.visibility as Visibility)),
      policy: Math.max(0, POLICY.indexOf(d.group.joinPolicy as JoinPolicy)),
      listed: d.group.listed,
      mode: area ? 1 : 0,
      center: area?.center ?? d.myLocation ?? WORLD,
      radius: area ? String(fromMeters(area.radiusMeters, unit)) : '5',
      unit: UNITS.indexOf(unit),
    };
    if (!area && !d.myLocation) startZoom = 2;
  });

  function radiusValue(text: string): number {
    const t = text.trim().replace(',', '.');
    return t === '' ? Number.NaN : Number(t);
  }

  const parsed = $derived.by((): { area: GroupArea | null; error: string } => {
    if (!form || form.mode === 0) return { area: null, error: '' };
    const unit = UNITS[form.unit] ?? 'mi';
    const value = radiusValue(form.radius);
    if (!Number.isFinite(value)) return { area: null, error: 'Enter how far the area reaches, like 5.' };
    try {
      return { area: normalizeArea({ center: form.center, radiusMeters: toMeters(value, unit), unit }), error: '' };
    } catch (e) {
      return { area: null, error: `${e instanceof Error ? e.message : 'That area is not valid'}.` };
    }
  });

  /** Keeps the same distance when the unit changes: 5 mi becomes 8 km, not 5 km. */
  function switchUnit(i: number) {
    if (!form || i === form.unit) return;
    const from = UNITS[form.unit] ?? 'mi';
    const to = UNITS[i] ?? 'mi';
    const value = radiusValue(form.radius);
    if (Number.isFinite(value)) form.radius = String(fromMeters(toMeters(value, from), to));
    form.unit = i;
  }

  async function locate(): Promise<LatLng | null> {
    const result = await onlocate();
    if (typeof result === 'string') {
      await explainLocationFailure(result, onopensettings);
      return null;
    }
    return result;
  }

  async function save() {
    if (!form || (form.mode === 1 && !parsed.area)) return;
    error = '';
    saving = true;
    try {
      await onsave({
        name: form.name.trim(),
        description: form.description.trim(),
        visibility: VIS[form.vis],
        joinPolicy: POLICY[form.policy],
        listed: form.listed,
        area: form.mode === 1 ? parsed.area : null,
      });
      toast('Settings saved');
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not save.';
    } finally {
      saving = false;
    }
  }
</script>

<Screen title="Group settings">
  <StateView state={$source} skeleton="detail" {onretry}>
    {#snippet ready(d: GroupAdminData)}
      {#if form}
        <scrollView>
          <stackLayout padding="0 16 32 16">
            <Field label="Name" bind:value={form.name} maxLength={LIMITS.groupNameMax} autocapitalize="words" />
            <Field label="Description" bind:value={form.description} multiline={true} maxLength={LIMITS.groupDescriptionMax} marginTop={12} />
            <Section inset={false} title="Who can see posts" marginTop={16}>
              <Segmented items={['Public', 'Private']} bind:selected={form.vis} />
            </Section>
            <Section inset={false} title="How people join" marginTop={16}>
              <Segmented items={['Anyone', 'Ask to join', 'Invite only']} bind:selected={form.policy} />
            </Section>
            <SwitchRow label="Show in search" bind:checked={form.listed} marginTop={16} />

            <Section inset={false} title="Who can post" marginTop={16}>
              <Segmented items={['Everyone', 'People within an area']} bind:selected={form.mode} />
              {#if form.mode === 0}
                <label text="Every member can post, comment and send messages in channels." class="caption soft" textWrap={true} marginTop={6} />
              {:else}
                <label text="Members whose last shared location is outside this area, or who have not shared one, can read the group but cannot post, comment or send messages in channels." class="caption soft" textWrap={true} marginTop={6} />
                <label text="Drag the map so the centre of the area is under the dot." class="caption soft" textWrap={true} marginTop={12} />
                <AreaMap map={d.map} bind:center={form.center} radiusMeters={parsed.area?.radiusMeters ?? null} picker={true} height={280}
                  initialZoom={startZoom} label={parsed.area ? `Map. The area reaches ${formatDistance(parsed.area.radiusMeters, parsed.area.unit)} from the centre of the map.` : 'Map. The centre of the map is the centre of the area.'}
                  onlocate={locate} marginTop={8} />
                <gridLayout rows="auto" columns="*, auto" marginTop={12}>
                  <Field col={0} label="Radius" bind:value={form.radius} keyboard="number" hint="5" error={parsed.error} returnKey="done" />
                  <Segmented col={1} items={['mi', 'km']} selected={form.unit} onselect={switchUnit} marginLeft={12} verticalAlignment="bottom" marginBottom={parsed.error ? 24 : 0} />
                </gridLayout>
                <label text="Dog Park checks each member's last shared location and never shows it to anyone, admins included. Admins with Manage group can always post." class="caption faint" textWrap={true} marginTop={8} />
              {/if}
            </Section>

            {#if error}<InlineError text={error} marginTop={12} />{/if}
            <Button text="Save settings" busy={saving} disabled={(form.mode === 1 && !parsed.area) || !form.name.trim()} marginTop={16} ontap={save} />
          </stackLayout>
        </scrollView>
      {/if}
    {/snippet}
  </StateView>
</Screen>
