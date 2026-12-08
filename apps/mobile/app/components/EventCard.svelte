<!-- An event in a list: date tile, name, time in the event's zone, place, group and the viewer's RSVP. -->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { EventItem } from '../data/types.ts';
  import { eventWhen, plural } from '../lib/format.ts';
  import DateTile from './DateTile.svelte';
  import Icon from '../ui/Icon.svelte';
  let { item, showGroup = true, compact = false, onopen, ...rest }: { item: EventItem; showGroup?: boolean; compact?: boolean; onopen?: () => void; [key: string]: unknown } = $props();
  const e = $derived(item.event);
  const rsvp = $derived(item.myRsvp?.status ?? '');
  const rsvpText = $derived(
    rsvp === 'going' ? 'You are going' : rsvp === 'interested' ? 'Interested' : rsvp === 'requested' ? 'Waiting for approval' : rsvp === 'declined' ? 'Not going' : '',
  );
  const when = $derived(eventWhen(e.startsAt, e.endsAt, e.timezone));
</script>

<gridLayout rows="auto"
  {...rest}
  columns="auto, *"
  class="card"
  width={compact ? 280 : undefined}
  accessible={true}
  accessibilityRole={AccessibilityRole.Button}
  accessibilityLabel={[e.cancelled ? 'Cancelled' : '', e.name, when, item.location?.name ?? '', showGroup ? item.group.name : '', rsvpText].filter(Boolean).join(', ')}
  ontap={() => onopen?.()}
>
  <DateTile col={0} at={e.startsAt} timeZone={e.timezone} cancelled={e.cancelled} />
  <stackLayout col={1} marginLeft={12}>
    {#if e.cancelled}<label text="CANCELLED" class="overline danger" />{/if}
    <label text={e.name} class="ink w-bold t-md" textWrap={true} maxLines={2} textDecoration={e.cancelled ? 'line-through' : 'none'} />
    <label text={when} class="caption soft" textWrap={true} marginTop={2} />
    {#if item.location && !compact}
      <gridLayout rows="auto" columns="auto, *" marginTop={4}>
        <Icon col={0} name={item.location.url && !item.location.address ? 'link' : 'location'} size={16} class="faint" />
        <label col={1} text={item.location.name} class="caption soft" marginLeft={4} />
      </gridLayout>
    {/if}
    <wrapLayout marginTop={6}>
      {#if showGroup}<label text={item.group.name} class="caption brand w-semibold" marginRight={10} />{/if}
      <label text={plural(e.goingCount, 'going', 'going')} class="caption faint" marginRight={10} />
      {#if rsvpText}<label text={rsvpText} class="flair {rsvp === 'going' ? 'accent-green' : rsvp === 'requested' ? 'accent-butter' : 'accent-slate'}" />{/if}
    </wrapLayout>
  </stackLayout>
</gridLayout>
