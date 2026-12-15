<!-- Events from all of the person's groups (and ones they joined as a guest), upcoming and past. -->
<script lang="ts">
  import type { RsvpStatus } from '@dogpark/shared';
  import type { EventRow, GroupRow } from '@dogpark/index';
  import Button from '../../ui/Button.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import Tabs from '../../ui/Tabs.svelte';
  import EventCard from '../../components/EventCard.svelte';
  import PageHeader from '../../components/PageHeader.svelte';
  import { eventPath } from '../../paths.ts';
  import type { LoadStatus } from '../../types.ts';

  interface Props {
    events: readonly { event: EventRow; group: GroupRow; rsvp: RsvpStatus | null }[];
    status: LoadStatus;
    canCreate: boolean;
    now?: number;
    onretry: () => void;
  }

  let { events, status, canCreate, now = Date.now(), onretry }: Props = $props();
  let which = $state<'upcoming' | 'going' | 'past'>('upcoming');
  const upcoming = $derived(events.filter((e) => (e.event.endsAt || e.event.startsAt) >= now).sort((a, b) => a.event.startsAt - b.event.startsAt));
  const going = $derived(upcoming.filter((e) => e.rsvp === 'going' || e.rsvp === 'requested'));
  const past = $derived(events.filter((e) => (e.event.endsAt || e.event.startsAt) < now).sort((a, b) => b.event.startsAt - a.event.startsAt));
  const list = $derived(which === 'upcoming' ? upcoming : which === 'going' ? going : past);
</script>

<PageHeader title="Events" subtitle="Everything coming up in your groups.">
  {#snippet actions()}{#if canCreate}<Button variant="primary" icon="plus" href="/events/new">New event</Button>{/if}{/snippet}
</PageHeader>

<div class="stack">
  <Tabs
    label="Which events"
    items={[
      { id: 'upcoming', label: 'Upcoming', count: upcoming.length },
      { id: 'going', label: "I'm going", count: going.length },
      { id: 'past', label: 'Past' },
    ]}
    active={which}
    onselect={(id) => (which = id as typeof which)}
  />
  <div id="tabpanel-{which}" role="tabpanel" class="stack" style:--gap="var(--space-sm)">
    {#if status === 'loading'}
      {#each { length: 4 }, i (i)}<Skeleton height="104px" radius="var(--radius-lg)" />{/each}
    {:else if status === 'error'}
      <InlineError message="Events could not be loaded." {onretry} />
    {:else if list.length === 0}
      <EmptyState
        icon="calendar"
        title={which === 'past' ? 'No past events' : which === 'going' ? "You haven't said you're going to anything" : 'Nothing coming up'}
        body={which === 'upcoming' ? 'When your groups plan events, they show up here.' : undefined}
      />
    {:else}
      <ul class="stack" role="list" style:--gap="var(--space-sm)">
        {#each list as e (e.event.uri)}
          <li><EventCard event={e.event} groupName={e.group.name} rsvp={e.rsvp} href={eventPath(e.group.handle, e.event.uri)} /></li>
        {/each}
      </ul>
    {/if}
  </div>
</div>
