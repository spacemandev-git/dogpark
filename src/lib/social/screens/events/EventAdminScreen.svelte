<!-- For an event's hosts: everyone who RSVP'd with their status, requests to accept, and who's checked in. -->
<script lang="ts">
  import type { RsvpStatus } from '@dogpark/shared';
  import type { EventRow, GroupRow } from '@dogpark/index';
  import Avatar from '../../ui/Avatar.svelte';
  import Button from '../../ui/Button.svelte';
  import Chip from '../../ui/Chip.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Tag from '../../ui/Tag.svelte';
  import PageHeader from '../../components/PageHeader.svelte';
  import { eventPath } from '../../paths.ts';
  import { eventWhen, timeOfDay } from '../../format.ts';
  import type { AttendeeView } from '../../types.ts';

  interface Props {
    event: EventRow;
    group: GroupRow;
    attendees: readonly AttendeeView[];
    isEventAdmin: boolean;
    ondecide: (attendeeDid: string, accept: boolean) => void;
    onundocheckin: (attendeeDid: string) => void;
    /** Takes a guest off the list; the share link changes, so they cannot come back by it. */
    onremoveguest: (attendeeDid: string) => void;
  }

  let { event, group, attendees, isEventAdmin, ondecide, onundocheckin, onremoveguest }: Props = $props();
  type Filter = 'all' | RsvpStatus | 'checkedIn';
  let filter = $state<Filter>('all');
  const count = (f: Filter) => attendees.filter((a) => match(a, f)).length;
  function match(a: AttendeeView, f: Filter) {
    if (f === 'all') return true;
    if (f === 'checkedIn') return a.checkedInAt > 0;
    return a.status === f;
  }
  const requests = $derived(attendees.filter((a) => a.status === 'requested'));
  const shown = $derived(attendees.filter((a) => match(a, filter)).sort((a, b) => a.user.displayName.localeCompare(b.user.displayName)));
  const FILTERS: { id: Filter; label: string }[] = [
    { id: 'all', label: 'All' },
    { id: 'going', label: 'Going' },
    { id: 'requested', label: 'Requested' },
    { id: 'interested', label: 'Interested' },
    { id: 'declined', label: "Can't go" },
    { id: 'checkedIn', label: 'Checked in' },
  ];
  const STATUS: Record<RsvpStatus, string> = { going: 'Going', interested: 'Interested', declined: "Can't go", requested: 'Requested' };
</script>

<PageHeader title="Attendees" subtitle="{event.name} · {eventWhen(event.startsAt, event.endsAt, event.timezone)}" back={{ href: eventPath(group.handle, event.uri), label: 'Back to event' }}>
  {#snippet actions()}{#if isEventAdmin}<Button variant="primary" icon="qr" href={eventPath(group.handle, event.uri, 'check-in')}>Scan tickets</Button>{/if}{/snippet}
</PageHeader>

{#if !isEventAdmin}
  <EmptyState icon="shield" title="Only hosts can see this" body="Event hosts and people with the “Manage events” power manage attendees." />
{:else}
  <div class="stack">
    <div class="stats">
      <div><span class="num">{count('going')}</span><span class="label">going</span></div>
      <div><span class="num">{count('checkedIn')}</span><span class="label">checked in</span></div>
      <div><span class="num">{requests.length}</span><span class="label">waiting</span></div>
      {#if event.capacity}<div><span class="num">{Math.max(0, event.capacity - count('going'))}</span><span class="label">places left</span></div>{/if}
    </div>

    {#if requests.length}
      <section class="card stack" aria-labelledby="req-title" style:--gap="var(--space-sm)">
        <h2 id="req-title" class="section-title">Asking to go</h2>
        <ul class="list" role="list">
          {#each requests as a (a.user.did)}
            <li class="person">
              <Avatar name={a.user.displayName} seed={a.user.did} src={a.user.avatarUrl} size={40} />
              <span class="names"><strong>{a.user.displayName}</strong><span class="muted small">@{a.user.handle}{a.isGuest ? ' · guest' : ''}</span></span>
              <Button size="sm" variant="ghost" onclick={() => ondecide(a.user.did, false)}>Decline</Button>
              <Button size="sm" variant="primary" onclick={() => ondecide(a.user.did, true)}>Accept</Button>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <div class="filters" role="group" aria-label="Filter attendees">
      {#each FILTERS as f (f.id)}
        <Chip selected={filter === f.id} onclick={() => (filter = f.id)}>{f.label} ({count(f.id)})</Chip>
      {/each}
    </div>

    {#if shown.length === 0}
      <EmptyState compact icon="groups" title="No one here" />
    {:else}
      <ul class="list card" role="list">
        {#each shown as a (a.user.did)}
          <li class="person">
            <Avatar name={a.user.displayName} seed={a.user.did} src={a.user.avatarUrl} size={40} />
            <span class="names">
              <strong>{a.user.displayName}</strong>
              <span class="muted small">@{a.user.handle}</span>
            </span>
            <span class="tags">
              <Tag tone={a.status === 'going' ? 'brand' : a.status === 'requested' ? 'warning' : 'neutral'}>{STATUS[a.status]}</Tag>
              {#if a.isGuest}<Tag accent="sky">Guest</Tag>{/if}
              {#if a.checkedInAt}<Tag tone="success" icon="check">In at {timeOfDay(a.checkedInAt)}</Tag>{/if}
            </span>
            {#if a.checkedInAt}<Button size="sm" variant="ghost" onclick={() => onundocheckin(a.user.did)}>Undo</Button>{/if}
            {#if a.isGuest}<Button size="sm" variant="ghost" onclick={() => onremoveguest(a.user.did)}>Remove</Button>{/if}
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

<style>
  .stats {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
    gap: var(--space-sm);
  }
  .stats > div {
    display: flex;
    flex-direction: column;
    padding: var(--space-md) var(--space-lg);
    border-radius: var(--radius-lg);
    background: var(--surface-alt);
  }
  .num {
    font-size: var(--text-xxl);
    font-weight: 800;
    font-variant-numeric: tabular-nums;
  }
  .label {
    color: var(--ink-soft);
    font-weight: var(--weight-semibold);
  }
  .card {
    padding: var(--space-md);
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .filters {
    display: flex;
    gap: var(--space-xs);
    overflow-x: auto;
    padding: 4px;
    margin: -4px;
  }
  .list {
    margin: 0;
    display: flex;
    flex-direction: column;
  }
  .person {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-sm) var(--space-md);
    padding: var(--space-sm) var(--space-xs);
  }
  .person + .person {
    border-top: 1px solid var(--line);
  }
  .names {
    flex: 1 1 140px;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .tags {
    display: flex;
    gap: var(--space-xs);
    flex-wrap: wrap;
  }
</style>
