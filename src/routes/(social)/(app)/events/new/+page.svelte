<!-- Create an event in one of the groups where the person can. ?group=<did> preselects one. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import { page } from '$app/state';
  import EventEditorScreen from '#lib/social/screens/events/EventEditorScreen.svelte';
  import Button from '#lib/social/ui/Button.svelte';
  import EmptyState from '#lib/social/ui/EmptyState.svelte';
  import Skeleton from '#lib/social/ui/Skeleton.svelte';
  import { newEventData } from '../data.svelte.ts';

  const data = newEventData();
</script>

<svelte:head><title>{titled('New event')}</title></svelte:head>
{#if data.groupsLoading}
  <div aria-busy="true"><Skeleton height="320px" radius="var(--radius-lg)" /></div>
{:else if data.groups.length === 0}
  <EmptyState icon="calendar" title="No group lets you create events" body="Events are made by the people a group gives that power to. Ask an admin of your group, or create a group of your own.">
    {#snippet action()}<Button href="/events">Back to events</Button>{/snippet}
  </EmptyState>
{:else}
  <EventEditorScreen groups={data.groups} saving={data.saving} error={data.error} onsave={data.onsave} initialGroupDid={page.url.searchParams.get('group') ?? undefined} backHref="/events" />
{/if}
