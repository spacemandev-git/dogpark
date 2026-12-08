<!-- Create or edit an event. Times are entered in the event's own time zone. Editing can also cancel it. -->
<script lang="ts">
  import { LIMITS } from '@dogpark/shared';
  import type { EventRow, GroupRow } from '@dogpark/stdb';
  import Banner from '../../ui/Banner.svelte';
  import Button from '../../ui/Button.svelte';
  import Select from '../../ui/Select.svelte';
  import TextArea from '../../ui/TextArea.svelte';
  import TextField from '../../ui/TextField.svelte';
  import Toggle from '../../ui/Toggle.svelte';
  import ConfirmDialog from '../../components/ConfirmDialog.svelte';
  import ImagePicker from '../../components/ImagePicker.svelte';
  import PageHeader from '../../components/PageHeader.svelte';
  import { toLocalInput } from '../../format.ts';
  import { parseLocation } from '../../rows.ts';
  import type { EventDraft } from '../drafts.ts';

  interface Props {
    /** Groups the viewer may create events in. */
    groups: readonly GroupRow[];
    initialGroupDid?: string;
    event?: EventRow;
    backHref: string;
    saving?: boolean;
    error?: string | null;
    onsave: (draft: EventDraft) => void;
    oncancelevent?: () => void;
  }

  let { groups, initialGroupDid = '', event, backHref, saving = false, error = null, onsave, oncancelevent }: Props = $props();
  // The form edits a copy of the event as it was when the screen opened.
  // svelte-ignore state_referenced_locally
  const e0 = event;
  // svelte-ignore state_referenced_locally
  const loc0 = e0 ? parseLocation(e0.location) : null;
  const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // svelte-ignore state_referenced_locally
  let groupDid = $state(e0?.groupDid ?? (initialGroupDid || groups[0]?.did || ''));
  let name = $state(e0?.name ?? '');
  let description = $state(e0?.description ?? '');
  let timezone = $state(e0?.timezone ?? localZone);
  let startsLocal = $state(e0 ? toLocalInput(e0.startsAt, e0.timezone) : '');
  let endsLocal = $state(e0 && e0.endsAt ? toLocalInput(e0.endsAt, e0.timezone) : '');
  let locName = $state(loc0?.name ?? '');
  let locAddress = $state(loc0?.address ?? '');
  let locUrl = $state(loc0?.url ?? '');
  let showAttendees = $state(e0?.showAttendees ?? true);
  let shareable = $state(e0?.shareable ?? false);
  let requiresApproval = $state(e0?.requiresApproval ?? false);
  let capacity = $state(e0?.capacity ? String(e0.capacity) : '');
  let banner = $state<File | null>(null);
  let submitted = $state(false);
  let confirmCancel = $state(false);

  const zones = (() => {
    try {
      return Intl.supportedValuesOf('timeZone');
    } catch {
      return [localZone];
    }
  })();
  const zoneOptions = zones.map((z) => ({ value: z, label: z.replaceAll('_', ' ') }));
  const nameError = $derived(submitted && !name.trim() ? 'Give the event a name.' : null);
  const startError = $derived(submitted && !startsLocal ? 'Choose when it starts.' : null);
  const endError = $derived(endsLocal && startsLocal && endsLocal <= startsLocal ? 'The end must be after the start.' : null);
  const capacityError = $derived(capacity && !/^\d+$/.test(capacity) ? 'Use a whole number, or leave it empty for no limit.' : null);
</script>

<PageHeader title={event ? 'Edit event' : 'New event'} back={{ href: backHref, label: 'Back' }} />

<form
  class="stack"
  novalidate
  onsubmit={(e) => {
    e.preventDefault();
    submitted = true;
    if (!name.trim() || !startsLocal || endError || capacityError || !groupDid) return;
    onsave({
      groupDid,
      name: name.trim(),
      description: description.trim(),
      startsLocal,
      endsLocal,
      timezone,
      location: locName.trim() ? { name: locName.trim(), address: locAddress.trim() || undefined, url: locUrl.trim() || undefined } : null,
      showAttendees,
      shareable,
      requiresApproval,
      capacity: capacity ? Number(capacity) : null,
      banner,
    });
  }}
>
  <section class="card stack" aria-labelledby="ev-what">
    <h2 id="ev-what" class="section-title">What</h2>
    {#if !event}
      {#if groups.length === 0}
        <Banner tone="warning">You can't create events in any of your groups. Ask an admin for the “Manage events” power.</Banner>
      {:else}
        <Select label="Group" options={groups.map((g) => ({ value: g.did, label: g.name }))} bind:value={groupDid} />
      {/if}
    {/if}
    <TextField label="Event name" bind:value={name} maxlength={LIMITS.eventNameMax} error={nameError} placeholder="Saturday park cleanup" />
    <TextArea label="Description" bind:value={description} rows={5} maxlength={LIMITS.eventDescriptionMax} hint="What to expect, what to bring, how to find you." />
    <ImagePicker label="Banner (optional)" shape="wide" bind:file={banner} currentUrl={event?.bannerUrl} />
  </section>

  <section class="card stack" aria-labelledby="ev-when">
    <h2 id="ev-when" class="section-title">When</h2>
    <div class="two">
      <TextField label="Starts" type="datetime-local" bind:value={startsLocal} error={startError} />
      <TextField label="Ends (optional)" type="datetime-local" bind:value={endsLocal} error={endError} />
    </div>
    <Select label="Time zone" options={zoneOptions} bind:value={timezone} hint="Everyone sees the event in this time zone, with their own time alongside if it differs." />
  </section>

  <section class="card stack" aria-labelledby="ev-where">
    <h2 id="ev-where" class="section-title">Where</h2>
    <TextField label="Place name" bind:value={locName} placeholder="Laurelhurst Park, east entrance" />
    <TextField label="Address (optional)" bind:value={locAddress} autocomplete="street-address" />
    <TextField label="Link (optional)" type="url" bind:value={locUrl} placeholder="https://" hint="A map link, or the meeting link for an online event." />
  </section>

  <section class="card stack" aria-labelledby="ev-who">
    <h2 id="ev-who" class="section-title">Guests</h2>
    <Toggle label="Show the guest list" description="Guests can see who else is going. Hosts always can." bind:checked={showAttendees} />
    <Toggle label="Approve each guest" description="People ask to go and a host accepts them before they get a ticket." bind:checked={requiresApproval} />
    <Toggle label="Allow a share link" description="People outside the group can RSVP through a link you share." bind:checked={shareable} />
    <TextField label="Capacity (optional)" bind:value={capacity} inputmode="numeric" error={capacityError} hint="Leave empty for no limit." />
  </section>

  {#if error}<Banner tone="danger">{error}</Banner>{/if}
  <div class="row actions">
    {#if event && oncancelevent && !event.cancelled}<Button variant="danger" onclick={() => (confirmCancel = true)}>Cancel event</Button>{/if}
    <span class="spacer"></span>
    <Button href={backHref} variant="ghost">Discard</Button>
    <Button type="submit" variant="primary" loading={saving} disabled={!event && groups.length === 0}>{event ? 'Save changes' : 'Create event'}</Button>
  </div>
</form>

{#if event && oncancelevent}
  <ConfirmDialog bind:open={confirmCancel} title="Cancel {event.name}?" body="Everyone who RSVP'd is told, and tickets stop working. The event stays visible, marked cancelled." confirmLabel="Cancel event" onconfirm={oncancelevent} />
{/if}

<style>
  .card {
    padding: var(--space-xl);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .two {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
    gap: var(--space-md);
  }
  .actions {
    flex-wrap: wrap;
  }
  .spacer {
    flex: 1;
  }
</style>
