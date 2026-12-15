<!-- An event in lists and strips: a calendar badge in the event's time zone, its name, group, place and turnout. -->
<script lang="ts">
  import type { RsvpStatus } from '@dogpark/shared';
  import type { EventRow } from '@dogpark/index';
  import Icon from '../icons/Icon.svelte';
  import Tag from '../ui/Tag.svelte';
  import { eventBadge, eventWhen, plural } from '../format.ts';
  import { parseLocation } from '../rows.ts';

  interface Props {
    event: EventRow;
    href: string;
    groupName?: string;
    rsvp?: RsvpStatus | null;
    variant?: 'row' | 'tile';
  }

  let { event, href, groupName, rsvp = null, variant = 'row' }: Props = $props();
  const badge = $derived(eventBadge(event.startsAt, event.timezone));
  const location = $derived(parseLocation(event.location));
  const RSVP_TAG = { going: 'Going', interested: 'Interested', declined: "Can't go", requested: 'Requested' } as const;
</script>

<a class={['event-card', variant, { cancelled: event.cancelled }]} {href}>
  {#if variant === 'tile'}
    <span class="banner">
      {#if event.bannerUrl}<img src={event.bannerUrl} alt="" loading="lazy" />{/if}
    </span>
  {/if}
  <span class="inner">
    <span class="badge" aria-hidden="true"><span class="month">{badge.month}</span><span class="day">{badge.day}</span></span>
    <span class="text">
      <span class="name">{event.name}</span>
      <span class="when"><Icon name="clock" size={16} />{eventWhen(event.startsAt, event.endsAt, event.timezone)}</span>
      {#if location}<span class="where"><Icon name="pin" size={16} />{location.name}</span>{/if}
      <span class="tags">
        {#if event.cancelled}<Tag tone="danger">Cancelled</Tag>{/if}
        {#if rsvp}<Tag tone={rsvp === 'going' ? 'brand' : rsvp === 'requested' ? 'warning' : 'neutral'}>{RSVP_TAG[rsvp]}</Tag>{/if}
        {#if groupName}<span class="group">{groupName}</span>{/if}
        <span class="going">{plural(event.goingCount, 'going', 'going')}</span>
      </span>
    </span>
  </span>
</a>

<style>
  .event-card {
    display: flex;
    flex-direction: column;
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
    text-decoration: none;
    overflow: hidden;
    min-width: 0;
    /* The variant class "row" is also a global layout utility, which centres its children. */
    align-items: stretch;
  }
  .event-card:hover {
    border-color: var(--control-line);
  }
  .event-card:hover .name {
    text-decoration: underline;
  }
  .event-card:focus-visible {
    border-radius: var(--radius-lg);
  }
  .banner {
    display: block;
    height: 96px;
    background: var(--accent-peach-fill);
  }
  .banner img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .inner {
    display: flex;
    gap: var(--space-md);
    padding: var(--space-md) var(--space-lg);
  }
  .badge {
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    width: 52px;
    height: 56px;
    border-radius: var(--radius-md);
    background: var(--accent-peach-fill);
    color: var(--accent-peach-ink);
    line-height: 1.1;
  }
  .month {
    font-size: var(--text-xs);
    font-weight: var(--weight-bold);
    letter-spacing: 0.06em;
  }
  .day {
    font-size: var(--text-xl);
    font-weight: 800;
  }
  .text {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .name {
    font-weight: var(--weight-bold);
    font-size: var(--text-md);
  }
  .cancelled .name {
    text-decoration: line-through;
  }
  .when,
  .where {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--ink-soft);
    font-size: var(--text-sm);
  }
  .tags {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px var(--space-sm);
    margin-top: 4px;
    font-size: var(--text-sm);
    color: var(--ink-soft);
  }
  .group {
    font-weight: var(--weight-semibold);
    color: var(--ink);
  }
  .tile {
    width: 280px;
    flex: none;
  }
</style>
