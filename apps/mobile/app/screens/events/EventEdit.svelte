<!--
  Create or edit an event, as a modal. Date and time are entered as they read in the event's time
  zone (which defaults to the phone's), then converted to an instant, so a host travelling or
  planning for another city gets what they typed.
-->
<script lang="ts">
  import { Dialogs } from '@nativescript/core';
  import { LIMITS } from '@dogpark/shared';
  import type { EventDraft, PickedFile } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import Field from '../../ui/Field.svelte';
  import SwitchRow from '../../ui/SwitchRow.svelte';
  import Section from '../../ui/Section.svelte';
  import Button from '../../ui/Button.svelte';
  import Dialog from '../../ui/Dialog.svelte';
  import ListRow from '../../ui/ListRow.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import { deviceTimeZone, fromWallClock, toWallClock, type WallClock } from '../../lib/format.ts';
  import { toastError } from '../../ui/toast.ts';

  let {
    initial = null,
    onpickimage,
    onsave,
    onclose,
  }: {
    initial?: EventDraft | null;
    onpickimage: () => Promise<PickedFile | null>;
    onsave: (draft: EventDraft) => Promise<void>;
    onclose: () => void;
  } = $props();

  const ZONES = ['America/Los_Angeles', 'America/Denver', 'America/Phoenix', 'America/Chicago', 'America/New_York', 'America/Anchorage', 'Pacific/Honolulu'];
  const pad = (n: number) => String(n).padStart(2, '0');

  // svelte-ignore state_referenced_locally -- the form starts from the event it was opened with.
  const start0 = initial;
  const zone0 = start0?.timezone || deviceTimeZone();
  const defaultStart = (() => {
    const w = toWallClock(Date.now() + 2 * 86_400_000, zone0);
    return { ...w, hour: 10, minute: 0 };
  })();

  let name = $state(start0?.name ?? '');
  let description = $state(start0?.description ?? '');
  let timezone = $state(zone0);
  let start = $state<WallClock>(start0 ? toWallClock(start0.startsAt, zone0) : defaultStart);
  let end = $state<WallClock>(start0?.endsAt ? toWallClock(start0.endsAt, zone0) : { ...defaultStart, hour: 12 });
  let placeName = $state(start0?.location?.name ?? '');
  let address = $state(start0?.location?.address ?? '');
  let showAttendees = $state(start0?.showAttendees ?? true);
  let shareable = $state(start0?.shareable ?? true);
  let requiresApproval = $state(start0?.requiresApproval ?? false);
  let capacity = $state(start0?.capacity ? String(start0.capacity) : '');
  let banner = $state<PickedFile | null>(null);
  let editing = $state<'startDate' | 'startTime' | 'endTime' | null>(null);
  let saving = $state(false);
  let error = $state('');

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dateText = (w: WallClock) => `${MONTHS[w.month - 1]} ${w.day}, ${w.year}`;
  const timeText = (w: WallClock) => `${((w.hour + 11) % 12) + 1}:${pad(w.minute)} ${w.hour < 12 ? 'AM' : 'PM'}`;

  async function pickZone() {
    const device = deviceTimeZone();
    const options = [...new Set([device, ...ZONES])].map((z) => z.replace(/_/g, ' '));
    const choice = await Dialogs.action({ title: 'Event time zone', cancelButtonText: 'Cancel', actions: options });
    const z = [...new Set([device, ...ZONES])].find((x) => x.replace(/_/g, ' ') === choice);
    if (z) timezone = z;
  }

  async function save() {
    error = '';
    const startsAt = fromWallClock(start, timezone);
    let endsAt = fromWallClock({ ...start, hour: end.hour, minute: end.minute }, timezone);
    // An end time earlier than the start means it runs past midnight.
    if (endsAt <= startsAt) endsAt += 86_400_000;
    const cap = capacity.trim() ? Number(capacity) : 0;
    if (!Number.isInteger(cap) || cap < 0) {
      error = 'Capacity must be a whole number, or empty for no limit.';
      return;
    }
    saving = true;
    try {
      await onsave({
        name: name.trim(),
        description: description.trim(),
        startsAt,
        endsAt,
        timezone,
        location: placeName.trim() ? { name: placeName.trim(), address: address.trim() || undefined } : null,
        showAttendees,
        shareable,
        requiresApproval,
        capacity: cap,
        banner,
      });
      onclose();
    } catch (e) {
      error = e instanceof Error ? e.message : 'Could not save the event.';
    } finally {
      saving = false;
    }
  }
</script>

<Screen title={start0 ? 'Edit event' : 'New event'} lead="close" onlead={onclose}>
  <scrollView>
    <stackLayout padding="0 16 32 16">
      <Field label="Name" bind:value={name} maxLength={LIMITS.eventNameMax} autocapitalize="sentences" hint="Saturday pack walk" />

      <Section inset={false} title="When" marginTop={16}>
        <stackLayout class="card" padding={0}>
          <ListRow title="Date" meta={dateText(start)} icon="calendar" ontap={() => (editing = 'startDate')} />
          <ListRow title="Starts" meta={timeText(start)} icon="schedule" ontap={() => (editing = 'startTime')} />
          <ListRow title="Ends" meta={timeText(end)} icon="schedule" ontap={() => (editing = 'endTime')} />
          <ListRow title="Time zone" meta={timezone.replace(/_/g, ' ')} icon="public" ontap={pickZone} />
        </stackLayout>
      </Section>

      <Section inset={false} title="Where" marginTop={16}>
        <Field label="Place" bind:value={placeName} hint="Bernal Hill, north gate" />
        <Field label="Address (optional)" bind:value={address} hint="Bernal Heights Blvd, San Francisco" marginTop={8} />
      </Section>

      <Field label="Details" bind:value={description} multiline={true} maxLength={LIMITS.eventDescriptionMax} hint="What to bring, where to meet, what happens if it rains" marginTop={16} />

      <Section inset={false} title="Guests" marginTop={16}>
        <SwitchRow label="Show the guest list" description="Off: only hosts see who is coming." bind:checked={showAttendees} />
        <SwitchRow label="Hosts approve guests" description="People ask to go, and a host confirms them." bind:checked={requiresApproval} />
        <SwitchRow label="Shareable link" description="Anyone signed in to Dog Park can open the link and RSVP, even if they are not in the group." bind:checked={shareable} />
        <Field label="Capacity (optional)" bind:value={capacity} keyboard="integer" hint="No limit" marginTop={8} />
      </Section>

      <Button text={banner ? `Banner: ${banner.name}` : 'Add a banner image'} variant="ghost" marginTop={12} ontap={async () => { try { banner = (await onpickimage()) ?? banner; } catch (e) { toastError(e); } }} />
      {#if error}<InlineError text={error} marginTop={12} />{/if}
      <Button text={start0 ? 'Save changes' : 'Create event'} busy={saving} disabled={!name.trim()} marginTop={16} ontap={save} />
    </stackLayout>
  </scrollView>

  {#snippet overlay()}
    <Dialog open={editing !== null} title={editing === 'startDate' ? 'Date' : editing === 'startTime' ? 'Start time' : 'End time'} body={`In ${timezone.replace(/_/g, ' ')}`} onclose={() => (editing = null)}>
      {#if editing === 'startDate'}
        <datePicker date={new Date(start.year, start.month - 1, start.day)} minDate={new Date(Date.now() - 86_400_000)}
          ondateChange={(e: { value: Date }) => (start = { ...start, year: e.value.getFullYear(), month: e.value.getMonth() + 1, day: e.value.getDate() })} />
      {:else if editing === 'startTime'}
        <timePicker hour={start.hour} minute={start.minute} ontimeChange={(e: { value: Date }) => (start = { ...start, hour: e.value.getHours(), minute: e.value.getMinutes() })} />
      {:else if editing === 'endTime'}
        <timePicker hour={end.hour} minute={end.minute} ontimeChange={(e: { value: Date }) => (end = { ...end, hour: e.value.getHours(), minute: e.value.getMinutes() })} />
      {/if}
      <Button text="Done" marginTop={12} ontap={() => (editing = null)} />
    </Dialog>
  {/snippet}
</Screen>
