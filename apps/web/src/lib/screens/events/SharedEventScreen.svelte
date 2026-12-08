<!--
  The page behind an event's share link, for someone who is not in the group (or not signed in):
  what and when, and RSVP as a guest. Members are pointed to the full event page instead.
-->
<script lang="ts">
  import type { RsvpStatus, SharedEventPreview } from '@dogpark/shared';
  import Banner from '../../ui/Banner.svelte';
  import Button from '../../ui/Button.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Icon from '../../icons/Icon.svelte';
  import Skeleton from '../../ui/Skeleton.svelte';
  import Logo from '../../components/Logo.svelte';
  import RsvpButtons from '../../components/RsvpButtons.svelte';
  import TicketQr from '../../components/TicketQr.svelte';
  import { eventWhen, plural } from '../../format.ts';
  import type { LoadStatus } from '../../types.ts';

  interface Props {
    preview: SharedEventPreview | null;
    status: LoadStatus;
    signedIn: boolean;
    viewerName?: string;
    ticketCode?: string | null;
    memberHref?: string;
    rsvpBusy?: boolean;
    onrsvp: (status: Exclude<RsvpStatus, 'requested'>) => void;
    onsignin: () => void;
  }

  let { preview, status, signedIn, viewerName = '', ticketCode = null, memberHref, rsvpBusy = false, onrsvp, onsignin }: Props = $props();
  const e = $derived(preview?.event);
</script>

<div class="shared">
  <a href="/" class="logo" aria-label="Dog Park home"><Logo size={36} /></a>
  {#if status === 'loading'}
    <div class="card stack" aria-busy="true"><Skeleton height="160px" radius="var(--radius-lg)" /><Skeleton width="70%" height="28px" /><Skeleton lines={3} /></div>
  {:else if !preview || !e}
    <EmptyState icon="calendar" title="This link doesn't work" body="The event may have been removed, or the hosts stopped sharing it." />
  {:else}
    <article class="card stack">
      <div class="banner">{#if e.bannerUrl}<img src={e.bannerUrl} alt="" />{/if}</div>
      <p class="kicker">{e.groupName} invites you</p>
      <h1>{e.name}</h1>
      {#if e.cancelled}<Banner tone="danger" title="This event is cancelled" />{/if}
      <ul class="facts" role="list">
        <li><Icon name="clock" /><span>{eventWhen(e.startsAt, e.endsAt, e.timezone)}</span></li>
        {#if e.location}<li><Icon name="pin" /><span><strong>{e.location.name}</strong>{#if e.location.address}<br />{e.location.address}{/if}</span></li>{/if}
        <li><Icon name="groups" /><span>{plural(e.goingCount, 'person', 'people')} going</span></li>
      </ul>
      {#if e.description}<p class="desc">{e.description}</p>{/if}

      {#if preview.viewer?.isGroupMember && memberHref}
        <Banner tone="info" title="You're in {e.groupName}">
          See the full event, with the guest list and your ticket, in the group.
          {#snippet action()}<Button href={memberHref} size="sm">Open event</Button>{/snippet}
        </Banner>
      {:else if !e.cancelled}
        {#if signedIn}
          <div class="stack" style:--gap="var(--space-sm)">
            <h2 class="section-title">Are you going{viewerName ? `, ${viewerName.split(' ')[0]}` : ''}?</h2>
            <RsvpButtons status={preview.viewer?.rsvp ?? null} requiresApproval={e.requiresApproval} disabled={rsvpBusy} onchange={onrsvp} />
            <p class="small muted">You'll come as a guest. You don't need to join {e.groupName}.</p>
          </div>
          {#if ticketCode && preview.viewer?.rsvp === 'going'}
            <TicketQr code={ticketCode} eventName={e.name} attendeeName={viewerName} when={eventWhen(e.startsAt, e.endsAt, e.timezone)} />
          {/if}
        {:else}
          <div class="stack" style:--gap="var(--space-sm)">
            <Button variant="primary" full onclick={onsignin}>Sign in to RSVP</Button>
            <p class="small muted">Use your Dog Park account or any atproto account, like Bluesky. New here? You can create one in a minute.</p>
          </div>
        {/if}
      {/if}
    </article>
  {/if}
</div>

<style>
  .shared {
    max-width: 640px;
    margin: 0 auto;
    padding: var(--space-lg) var(--space-lg) var(--space-xxxl);
    display: flex;
    flex-direction: column;
    gap: var(--space-lg);
  }
  .logo {
    text-decoration: none;
    width: max-content;
    min-height: 44px;
    display: flex;
    align-items: center;
  }
  .card {
    padding: var(--space-lg);
    border-radius: var(--radius-xl);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .banner {
    aspect-ratio: 2.4 / 1;
    border-radius: var(--radius-lg);
    background: var(--accent-peach-fill);
    overflow: hidden;
  }
  .banner img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .kicker {
    font-weight: var(--weight-bold);
    color: var(--ink-soft);
  }
  h1 {
    font-size: var(--text-xxl);
  }
  .facts {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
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
  .desc {
    white-space: pre-wrap;
  }
</style>
