<!-- Events tab: upcoming events across the person's groups, and past ones. -->
<script lang="ts">
  import type { EventsData, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Segmented from '../../ui/Segmented.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Button from '../../ui/Button.svelte';
  import EventCard from '../../components/EventCard.svelte';

  let { source, onretry, onevent, onfindgroups, onscan }: {
    source: Source<EventsData>;
    onretry: () => void;
    onevent: (uri: string) => void;
    onfindgroups: () => void;
    /** Opens the check-in scanner, for hosts at the door. */
    onscan: () => void;
  } = $props();

  let view = $state(0);
</script>

<Screen title="Events" large={true} lead="none" actions={[{ icon: 'qrScan', label: 'Check people in', ontap: onscan }]}>
  <StateView state={$source} skeleton="list" {onretry}>
    {#snippet ready(d: EventsData)}
      {@const list = view === 0 ? d.upcoming : d.past}
      <gridLayout rows="auto, *">
        <Segmented row={0} items={['Upcoming', 'Past']} bind:selected={view} margin="0 12 8 12" />
        {#if list.length === 0}
          <EmptyState row={1} icon="event" title={view === 0 ? 'No upcoming events' : 'No past events'} body={view === 0 ? 'Events from your groups appear here. Group admins can create them from the group’s Events tab.' : 'Events you were invited to will stay here after they happen.'}>
            {#if view === 0}<Button text="Find groups" variant="soft" ontap={onfindgroups} />{/if}
          </EmptyState>
        {:else}
          <scrollView row={1}>
            <stackLayout paddingBottom={24}>
              {#each list as e (e.event.uri)}
                <EventCard item={e} margin="0 16 8 16" onopen={() => onevent(e.event.uri)} />
              {/each}
            </stackLayout>
          </scrollView>
        {/if}
      </gridLayout>
    {/snippet}
  </StateView>
</Screen>
