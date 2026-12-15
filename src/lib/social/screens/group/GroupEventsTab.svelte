<!-- A group's events: upcoming first, then past. Holders of `manageEvents` can create one. -->
<script lang="ts">
  import { hasPower, type RsvpStatus } from '@dogpark/shared';
  import type { EventRow } from '@dogpark/index';
  import Button from '../../ui/Button.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import Tabs from '../../ui/Tabs.svelte';
  import EventCard from '../../components/EventCard.svelte';
  import { eventPath } from '../../paths.ts';
  import type { GroupView, LoadStatus } from '../../types.ts';

  interface Props {
    view: GroupView;
    events: readonly EventRow[];
    rsvpOf: (eventUri: string) => RsvpStatus | null;
    status: LoadStatus;
    now?: number;
    onretry: () => void;
  }

  let { view, events, rsvpOf, status, now = Date.now(), onretry }: Props = $props();
  let which = $state<'upcoming' | 'past'>('upcoming');
  const upcoming = $derived(events.filter((e) => (e.endsAt || e.startsAt) >= now).sort((a, b) => a.startsAt - b.startsAt));
  const past = $derived(events.filter((e) => (e.endsAt || e.startsAt) < now).sort((a, b) => b.startsAt - a.startsAt));
  const list = $derived(which === 'upcoming' ? upcoming : past);
  const canCreate = $derived(hasPower(view.powers, 'manageEvents'));
</script>

<div class="stack">
  <div class="bar">
    <Tabs label="Which events" items={[{ id: 'upcoming', label: 'Upcoming', count: upcoming.length }, { id: 'past', label: 'Past' }]} active={which} onselect={(id) => (which = id as 'upcoming' | 'past')} />
    {#if canCreate}<Button variant="primary" icon="plus" size="sm" href="/events/new?group={encodeURIComponent(view.group.did)}">New event</Button>{/if}
  </div>
  <div id="tabpanel-{which}" role="tabpanel" class="stack">
    {#if status === 'loading'}
      {#each { length: 3 }, i (i)}<Skeleton height="96px" radius="var(--radius-lg)" />{/each}
    {:else if status === 'error'}
      <InlineError message="Events could not be loaded." {onretry} />
    {:else if list.length === 0}
      <EmptyState
        icon="calendar"
        title={which === 'upcoming' ? 'Nothing planned yet' : 'No past events'}
        body={which === 'upcoming' ? (canCreate ? 'Plan a meetup, a workday or a walk.' : 'When the group plans something, it shows up here.') : undefined}
      />
    {:else}
      <ul class="stack" role="list" style:--gap="var(--space-sm)">
        {#each list as event (event.uri)}
          <li><EventCard {event} rsvp={rsvpOf(event.uri)} href={eventPath(view.group.handle, event.uri)} /></li>
        {/each}
      </ul>
    {/if}
  </div>
</div>

<style>
  .bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: var(--space-md);
    flex-wrap: wrap;
  }
</style>
