<!-- Gallery specimens for events: list, detail in every RSVP sample, editor, admin, check-in, share link. -->
<script lang="ts">
  import { EVENT_NOTIFY_DEFAULTS, hasPower, type RsvpStatus } from '@dogpark/shared';
  import type { EventRow } from '@dogpark/index';
  import { ALL_GROUPS, DOGS, EV_5K, EV_CANCELLED, EV_PAST, EV_PUPPY, EV_QA, EV_WALK, EV_WORKDAY, GARDEN, MY_TICKET, NOW, PRIYA, ME } from '../fixtures/index.ts';
  import { ALL_MY_EVENTS, MY_GROUP_VIEWS, VIEWER, attendeesOf, sharedPreviewOf } from '../fixtures/views.ts';
  import EventsScreen from '../screens/events/EventsScreen.svelte';
  import EventScreen from '../screens/events/EventScreen.svelte';
  import EventEditorScreen from '../screens/events/EventEditorScreen.svelte';
  import EventAdminScreen from '../screens/events/EventAdminScreen.svelte';
  import CheckInScreen from '../screens/events/CheckInScreen.svelte';
  import SharedEventScreen from '../screens/events/SharedEventScreen.svelte';
  import type { ScanResult } from '../scan.ts';
  import type { LoadStatus } from '../types.ts';

  let { id, sample }: { id: string; sample: string } = $props();
  const noop = () => {};
  const st = (s: string): LoadStatus => (s === 'loading' ? 'loading' : s === 'error' ? 'error' : 'ready');
  const groupOf = (e: EventRow) => ALL_GROUPS.find((g) => g.did === e.groupDid) ?? DOGS;
  const editableGroups = [...MY_GROUP_VIEWS.values()].filter((v) => hasPower(v.powers, 'manageEvents')).map((v) => v.group);

  const detail = $derived.by((): { e: EventRow; rsvp: RsvpStatus | null } => {
    switch (sample) {
      case 'interested': return { e: EV_5K, rsvp: 'interested' };
      case 'not-responded': return { e: EV_5K, rsvp: null };
      case 'needs-approval': return { e: EV_WORKDAY, rsvp: null };
      case 'requested': return { e: EV_WORKDAY, rsvp: 'requested' };
      case 'attendees-hidden': return { e: EV_PUPPY, rsvp: 'going' };
      case 'online-other-timezone': return { e: EV_QA, rsvp: null };
      case 'past': return { e: EV_PAST, rsvp: 'going' };
      case 'cancelled': return { e: EV_CANCELLED, rsvp: 'going' };
      default: return { e: EV_WALK, rsvp: 'going' };
    }
  });

  const scan = $derived.by((): ScanResult | null => {
    if (sample === 'checked-in') return { kind: 'checkedIn', name: ME.displayName, did: ME.did, avatarUrl: ME.avatarUrl, at: NOW };
    if (sample === 'already-checked-in') return { kind: 'already', name: PRIYA.displayName, did: PRIYA.did, avatarUrl: PRIYA.avatarUrl, firstAt: NOW - 22 * 60_000 };
    if (sample === 'not-valid') return { kind: 'invalid', message: "This code isn't a ticket for this event, or it was canceled." };
    return null;
  });

  const shared = $derived.by(() => {
    const e = sample === 'cancelled' ? EV_CANCELLED : sample === 'past' ? EV_PAST : sample === 'requested' ? EV_WORKDAY : EV_WALK;
    const rsvp: RsvpStatus | null = sample === 'going' ? 'going' : sample === 'requested' ? 'requested' : null;
    return sharedPreviewOf(e, { isGroupMember: sample === 'group-member', rsvp });
  });
</script>

{#if id === 'events'}
  <EventsScreen events={sample === 'populated' || sample === 'cannot-create' ? ALL_MY_EVENTS : []} status={st(sample)} canCreate={sample !== 'cannot-create'} now={NOW} onretry={noop} />
{:else if id === 'event'}
  {#key sample}
    <EventScreen
      event={sample === 'loading' || sample === 'error' || sample === 'not-found' ? null : detail.e}
      status={st(sample)}
      group={groupOf(detail.e)}
      viewer={VIEWER}
      rsvp={detail.rsvp}
      ticket={detail.rsvp === 'going' && detail.e === EV_WALK ? MY_TICKET : null}
      attendees={attendeesOf(detail.e)}
      isEventAdmin={sample === 'as-event-admin'}
      shareUrl={detail.e.shareToken ? `https://dogpark.space/e/${detail.e.shareToken}` : null}
      rsvpBusy={sample === 'rsvp-busy'}
      now={NOW}
      notify={sample === 'interested' ? { ...EVENT_NOTIFY_DEFAULTS, updates: 'app', remindBefore: 1440 } : sample === 'as-event-admin' ? { ...EVENT_NOTIFY_DEFAULTS, rsvps: 'push' } : EVENT_NOTIFY_DEFAULTS}
      onnotifychange={() => true}
      onrsvp={noop}
      oncopyshare={noop}
      onretry={noop}
    />
  {/key}
{:else if id === 'event-editor'}
  {#key sample}
    <EventEditorScreen
      groups={sample === 'no-groups' ? [] : editableGroups}
      initialGroupDid={sample === 'new-in-group' ? GARDEN.did : undefined}
      event={sample === 'edit' || sample === 'saving' || sample === 'error' ? EV_WALK : undefined}
      backHref="/events"
      saving={sample === 'saving'}
      error={sample === 'error' ? "The event wasn't saved: the start time is in the past." : null}
      onsave={noop}
      oncancelevent={sample === 'edit' ? noop : undefined}
    />
  {/key}
{:else if id === 'event-admin'}
  {@const e = sample === 'approvals' ? EV_WORKDAY : EV_WALK}
  <EventAdminScreen event={e} group={groupOf(e)} attendees={attendeesOf(e)} isEventAdmin={sample !== 'not-admin'} ondecide={noop} onundocheckin={noop} onremoveguest={noop} />
{:else if id === 'check-in'}
  {#key sample}
    <CheckInScreen
      event={EV_WALK}
      group={DOGS}
      isEventAdmin={sample !== 'not-admin'}
      checkedIn={sample === 'checked-in' ? 9 : 8}
      going={EV_WALK.goingCount}
      result={scan}
      checking={sample === 'checking'}
      initialCamera={sample === 'camera-denied' ? 'denied' : sample === 'no-camera' ? 'unavailable' : 'idle'}
      oncode={noop}
      onnext={noop}
    />
  {/key}
{:else if id === 'shared-event'}
  {#key sample}
    <SharedEventScreen
      preview={sample === 'loading' || sample === 'invalid-link' || sample === 'error' ? null : shared}
      status={st(sample)}
      signedIn={sample !== 'signed-out'}
      viewerName={VIEWER.user.displayName}
      ticketCode={sample === 'going' ? MY_TICKET.code : null}
      memberHref="/g/laurelhurst-dogs.groups.dogpark.space/events/3lcevt0000a"
      onrsvp={noop}
      onsignin={noop}
    />
  {/key}
{/if}
