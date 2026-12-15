<!--
  An event: banner, name, time in the event's zone, place, description, RSVP, the person's QR ticket
  once they're going, the guest list (or the host's note that it's hidden), the share link, and links
  to the admin tools for its hosts.
-->
<script lang="ts">
  import type { EventNotifySettings, RsvpStatus } from '@dogpark/shared';
  import type { EventRow, GroupRow, TicketRow } from '@dogpark/index';
  import Avatar from '../../ui/Avatar.svelte';
  import Banner from '../../ui/Banner.svelte';
  import Button from '../../ui/Button.svelte';
  import Card from '../../ui/Card.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Icon from '../../icons/Icon.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import TextField from '../../ui/TextField.svelte';
  import EventNotifySection from '../../components/EventNotifySection.svelte';
  import PageHeader from '../../components/PageHeader.svelte';
  import RsvpButtons from '../../components/RsvpButtons.svelte';
  import TicketQr from '../../components/TicketQr.svelte';
  import { eventWhen, plural } from '../../format.ts';
  import { eventPath, groupPath, profilePath } from '../../paths.ts';
  import { parseLocation } from '../../rows.ts';
  import type { AttendeeView, LoadStatus, Viewer } from '../../types.ts';

  interface Props {
    event: EventRow | null;
    status: LoadStatus;
    group: GroupRow;
    viewer: Viewer;
    rsvp: RsvpStatus | null;
    ticket: TicketRow | null;
    attendees: readonly AttendeeView[];
    /** Event hosts and holders of `manageEvents`. */
    isEventAdmin: boolean;
    /** Present for members on shareable events. */
    shareUrl?: string | null;
    rsvpBusy?: boolean;
    now?: number;
    /** The viewer's notification settings for this event, with the defaults filled in. */
    notify?: EventNotifySettings;
    /** Saves a change to them; answers false when it failed. */
    onnotifychange?: (change: Partial<EventNotifySettings>) => Promise<boolean> | boolean;
    onrsvp: (status: Exclude<RsvpStatus, 'requested'>) => void;
    oncopyshare?: () => void;
    onretry: () => void;
  }

  let { event, status, group, viewer, rsvp, ticket, attendees, isEventAdmin, shareUrl = null, rsvpBusy = false, now = Date.now(), notify, onnotifychange, onrsvp, oncopyshare, onretry }: Props = $props();
  const location = $derived(event ? parseLocation(event.location) : null);
  const viewerZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const past = $derived(!!event && (event.endsAt || event.startsAt) < now);
  const full = $derived(!!event && event.capacity > 0 && event.goingCount >= event.capacity);
  const going = $derived(attendees.filter((a) => a.status === 'going'));
  const interested = $derived(attendees.filter((a) => a.status === 'interested'));
  // Reminders go to people going or interested; changes also reach someone waiting on a host.
  const attending = $derived(rsvp === 'going' || rsvp === 'interested');
  const showNotify = $derived(!!event && !event.cancelled && !past && (attending || rsvp === 'requested' || isEventAdmin));
</script>

<PageHeader title="Event" subtitle={group.name} back={{ href: groupPath(group.handle, 'events'), label: `Back to ${group.name} events` }} />

{#if status === 'loading'}
  <div class="stack" aria-busy="true"><Skeleton height="200px" radius="var(--radius-lg)" /><Skeleton width="60%" height="28px" /><Skeleton lines={4} /></div>
{:else if status === 'error'}
  <InlineError message="This event could not be loaded." {onretry} />
{:else if !event}
  <EmptyState icon="calendar" title="This event isn't available" body="It may have been removed, or it belongs to a group you aren't in." />
{:else}
  <article class="event stack">
    <div class="banner">{#if event.bannerUrl}<img src={event.bannerUrl} alt="" />{/if}</div>
    <h2 class="name">{event.name}</h2>
    {#if event.cancelled}<Banner tone="danger" title="This event is cancelled">The hosts called it off. Your ticket no longer works.</Banner>{/if}

    <ul class="facts" role="list">
      <li>
        <Icon name="clock" />
        <span>
          {eventWhen(event.startsAt, event.endsAt, event.timezone)}
          {#if event.timezone !== viewerZone}<span class="muted small block">Your time: {eventWhen(event.startsAt, event.endsAt, viewerZone)}</span>{/if}
        </span>
      </li>
      {#if location}
        <li>
          <Icon name="pin" />
          <span>
            <strong>{location.name}</strong>
            {#if location.address}<span class="block muted">{location.address}</span>{/if}
            {#if location.url}<a href={location.url} target="_blank" rel="noopener noreferrer" class="block">Open link</a>{/if}
          </span>
        </li>
      {/if}
      <li><Icon name="groups" /><span>Hosted by <a href={groupPath(group.handle)}>{group.name}</a> · {plural(event.goingCount, 'person', 'people')} going{event.capacity ? ` · ${event.capacity} places` : ''}</span></li>
    </ul>

    {#if !event.cancelled && !past}
      <Card tone="quiet" label="Your RSVP">
        <div class="stack" style:--gap="var(--space-sm)">
          <RsvpButtons status={rsvp} requiresApproval={event.requiresApproval} {full} disabled={rsvpBusy} onchange={onrsvp} />
          {#if rsvp === 'requested'}<p class="small">You asked to go. A host will accept or decline, and you'll get a notification.</p>{/if}
          {#if full && rsvp !== 'going'}<p class="small">This event is full.</p>{/if}
          {#if event.requiresApproval && !rsvp}<p class="small muted">The hosts approve each guest.</p>{/if}
        </div>
      </Card>
    {/if}

    {#if ticket && rsvp === 'going' && !event.cancelled}
      <TicketQr code={ticket.code} eventName={event.name} attendeeName={viewer.user.displayName} when={eventWhen(event.startsAt, event.endsAt, event.timezone)} />
    {/if}

    {#if event.description}
      <section aria-labelledby="ev-about">
        <h3 id="ev-about" class="section-title">About this event</h3>
        <p class="desc">{event.description}</p>
      </section>
    {/if}

    <section aria-labelledby="ev-guests" class="stack" style:--gap="var(--space-sm)">
      <h3 id="ev-guests" class="section-title">Who's going</h3>
      {#if !event.showAttendees && !isEventAdmin}
        <p class="muted"><Icon name="hide" size={18} /> The host has hidden the guest list.</p>
      {:else if going.length === 0 && interested.length === 0}
        <p class="muted">No one yet.</p>
      {:else}
        <ul class="guests" role="list">
          {#each [...going, ...interested] as a (a.user.did)}
            <li>
              <Avatar name={a.user.displayName} seed={a.user.did} src={a.user.avatarUrl} size={36} href={profilePath(a.user.handle)} />
              <a class="g-name" href={profilePath(a.user.handle)}>{a.user.displayName}</a>
              <span class="muted small">{a.status === 'going' ? 'Going' : 'Interested'}{a.isGuest ? ' · guest' : ''}</span>
            </li>
          {/each}
        </ul>
        {#if !event.showAttendees}<p class="small muted">Only hosts see this list.</p>{/if}
      {/if}
    </section>

    {#if shareUrl && event.shareable}
      <section aria-labelledby="ev-share" class="share stack" style:--gap="var(--space-sm)">
        <h3 id="ev-share" class="section-title">Invite people outside the group</h3>
        <p class="small muted">Anyone with this link can see the event and RSVP as a guest, without joining {group.name}.</p>
        <div class="share-row">
          <TextField label="Share link" hideLabel value={shareUrl} readonly onfocus={(e) => (e.currentTarget as HTMLInputElement).select()} />
          <Button icon="copy" onclick={oncopyshare}>Copy</Button>
        </div>
      </section>
    {/if}

    {#if showNotify && notify && onnotifychange}
      <EventNotifySection settings={notify} {attending} {isEventAdmin} onchange={onnotifychange} />
    {/if}

    {#if isEventAdmin}
      <div class="admin row">
        <Button icon="edit" href={eventPath(group.handle, event.uri, 'edit')}>Edit event</Button>
        <Button icon="groups" href={eventPath(group.handle, event.uri, 'manage')}>Attendees</Button>
        <Button icon="qr" variant="primary" href={eventPath(group.handle, event.uri, 'check-in')}>Check people in</Button>
      </div>
    {/if}
  </article>
{/if}

<style>
  .banner {
    aspect-ratio: 3 / 1;
    border-radius: var(--radius-lg);
    background: var(--accent-peach-fill);
    overflow: hidden;
  }
  .banner img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .name {
    font-size: var(--text-xxl);
  }
  .facts {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
    margin: 0;
  }
  .facts li {
    display: flex;
    gap: var(--space-md);
    align-items: flex-start;
  }
  .facts :global(svg) {
    color: var(--ink-soft);
    margin-top: 2px;
  }
  .block {
    display: block;
  }
  .desc {
    white-space: pre-wrap;
    margin-top: var(--space-sm);
  }
  .guests {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 220px), 1fr));
    gap: var(--space-sm);
    margin: 0;
  }
  .guests li {
    display: grid;
    grid-template-columns: auto 1fr;
    grid-template-rows: auto auto;
    column-gap: var(--space-sm);
    align-items: center;
  }
  .guests li > :global(:first-child) {
    grid-row: span 2;
  }
  .g-name {
    font-weight: var(--weight-semibold);
    color: inherit;
    text-decoration: none;
  }
  .g-name:hover {
    text-decoration: underline;
  }
  .muted :global(svg) {
    display: inline;
    vertical-align: -3px;
  }
  .share {
    padding: var(--space-lg);
    border-radius: var(--radius-lg);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .share-row {
    display: flex;
    gap: var(--space-sm);
  }
  .share-row > :global(.field) {
    flex: 1;
  }
  .admin {
    padding-top: var(--space-md);
    border-top: 1px solid var(--line);
  }
</style>
