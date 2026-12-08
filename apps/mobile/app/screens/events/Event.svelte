<!--
  An event: banner, time in the event's own zone (with a note when that is not the phone's zone),
  place, RSVP, the guest list or a note that it is hidden, the person's QR ticket when they are going,
  notification settings (changes and a reminder for guests, new RSVPs for hosts), share, and the
  host's tools.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { EventNotifySettings, NotifyLevel, RsvpStatus } from '@dogpark/shared';
  import NotifyLevelRow from '../../components/NotifyLevelRow.svelte';
  import { REMIND_LABELS, sameSettings } from '../../lib/notify.ts';
  import type { EventData, Source } from '../../data/types.ts';
  import { mediaSrc } from '../../data/media.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Section from '../../ui/Section.svelte';
  import Chip from '../../ui/Chip.svelte';
  import Icon from '../../ui/Icon.svelte';
  import Button from '../../ui/Button.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import RichText from '../../ui/RichText.svelte';
  import DateTile from '../../components/DateTile.svelte';
  import Ticket from '../../components/Ticket.svelte';
  import { deviceTimeZone, eventWhen, plural, zoneDiffers } from '../../lib/format.ts';
  import { toast, toastError } from '../../ui/toast.ts';
  import type { HeaderAction } from '../../ui/types.ts';

  let {
    source,
    notify,
    onnotify,
    onretry,
    ongroup,
    onperson,
    onlink,
    onrsvp,
    onshare,
    onedit,
    onadmin,
    onscan,
    oncancel,
  }: {
    source: Source<EventData>;
    /** My notification settings for this event. */
    notify: Source<EventNotifySettings>;
    onnotify: (settings: EventNotifySettings) => Promise<void>;
    onretry: () => void;
    ongroup: (did: string) => void;
    onperson: (did: string) => void;
    onlink: (url: string) => void;
    onrsvp: (status: Exclude<RsvpStatus, 'requested'>) => Promise<RsvpStatus>;
    onshare: () => Promise<void>;
    onedit: () => void;
    onadmin: () => void;
    onscan: () => void;
    oncancel: () => Promise<void>;
  } = $props();

  let mine = $state<RsvpStatus | null | undefined>(undefined);
  let busy = $state(false);
  /** Settings just chosen, shown until the saved row comes back (or the save fails). */
  let localNotify = $state<EventNotifySettings | null>(null);

  $effect(() => {
    if (localNotify && $notify.status === 'ready' && sameSettings(localNotify, $notify.value)) localNotify = null;
  });

  async function saveNotify(next: EventNotifySettings) {
    localNotify = next;
    try {
      await onnotify(next);
    } catch (e) {
      localNotify = null;
      toastError(e);
    }
  }

  const loaded = $derived($source.status === 'ready' ? $source.value : null);

  function actions(d: EventData | null): HeaderAction[] {
    if (!d) return [];
    const list: HeaderAction[] = [];
    if (d.item.event.shareable) list.push({ icon: 'share', label: 'Share event', ontap: () => void onshare().catch(toastError) });
    if (d.viewer.isAdmin) list.push({ icon: 'edit', label: 'Edit event', ontap: onedit });
    return list;
  }

  async function rsvp(status: Exclude<RsvpStatus, 'requested'>) {
    busy = true;
    try {
      mine = await onrsvp(status);
      toast(mine === 'requested' ? 'Request sent. A host will confirm your spot.' : mine === 'going' ? 'See you there!' : 'RSVP saved');
    } catch (e) {
      toastError(e);
    } finally {
      busy = false;
    }
  }

  const RSVP_LABEL: Record<RsvpStatus, string> = { going: 'You are going', interested: 'You are interested', declined: 'You are not going', requested: 'Waiting for a host to confirm' };
</script>

<Screen title={loaded?.item.event.name ?? 'Event'} subtitle={loaded?.item.group.name ?? ''} actions={actions(loaded)}>
  <StateView state={$source} skeleton="detail" {onretry}>
    {#snippet ready(d: EventData)}
      {@const e = d.item.event}
      {@const status = mine === undefined ? ((d.item.myRsvp?.status as RsvpStatus | undefined) ?? null) : mine}
      {@const past = (e.endsAt || e.startsAt) < Date.now()}
      <scrollView>
        <stackLayout paddingBottom={32}>
          {#if e.bannerUrl}<image src={mediaSrc(e.bannerUrl)} height={160} stretch="aspectFill" accessibilityLabel="Event banner" />{/if}
          <gridLayout rows="auto" columns="auto, *" padding="16">
            <DateTile col={0} at={e.startsAt} timeZone={e.timezone} cancelled={e.cancelled} />
            <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
              <label text={e.name} class="h2 ink" textWrap={true} />
              <label text={d.item.group.name} class="brand w-bold" accessibilityRole={AccessibilityRole.Link} ontap={() => ongroup(d.item.group.did)} />
            </stackLayout>
          </gridLayout>

          {#if e.cancelled}<InlineError kind="error" text="This event was cancelled." margin="0 16 8 16" />{/if}

          <stackLayout padding="0 16">
            <gridLayout rows="auto" columns="auto, *">
              <Icon col={0} name="schedule" class="soft" verticalAlignment="top" />
              <stackLayout col={1} marginLeft={12}>
                <label text={eventWhen(e.startsAt, e.endsAt, e.timezone)} class="ink" textWrap={true} />
                {#if zoneDiffers(e.timezone, e.startsAt)}
                  <label text={`Times are in the event’s time zone (${e.timezone.replace(/_/g, ' ')}). In your time zone that is ${eventWhen(e.startsAt, e.endsAt, deviceTimeZone())}.`} class="caption soft" textWrap={true} marginTop={2} />
                {/if}
              </stackLayout>
            </gridLayout>
            {#if d.item.location}
              <gridLayout rows="auto" columns="auto, *" marginTop={12} ontap={d.item.location.url ? () => onlink(d.item.location!.url!) : undefined} accessible={true} accessibilityLabel={`Location: ${d.item.location.name}${d.item.location.address ? `, ${d.item.location.address}` : ''}`}>
                <Icon col={0} name="place" class="soft" verticalAlignment="top" />
                <stackLayout col={1} marginLeft={12}>
                  <label text={d.item.location.name} class={d.item.location.url ? 'link' : 'ink'} textWrap={true} />
                  {#if d.item.location.address}<label text={d.item.location.address} class="caption soft" textWrap={true} />{/if}
                </stackLayout>
              </gridLayout>
            {/if}
            <gridLayout rows="auto" columns="auto, *" marginTop={12}>
              <Icon col={0} name="groups" class="soft" />
              <label col={1} text={`${plural(e.goingCount, 'person', 'people')} going${e.capacity ? ` · ${e.capacity} spots` : ''}`} class="ink" marginLeft={12} verticalAlignment="middle" />
            </gridLayout>
            {#if d.hosts.length}
              <gridLayout rows="auto" columns="auto, *" marginTop={12}>
                <Icon col={0} name="person" class="soft" />
                <label col={1} text={`Hosted by ${d.hosts.map((h) => h.displayName).join(', ')}`} class="ink" textWrap={true} marginLeft={12} verticalAlignment="middle" />
              </gridLayout>
            {/if}
          </stackLayout>

          {#if !e.cancelled && !past}
            <Section title="Your RSVP" marginTop={16}>
              <stackLayout padding="0 16">
                {#if !d.viewer.isMember}
                  <InlineError kind="info" text="Join the group to RSVP." />
                {:else}
                  {#if status}<label text={RSVP_LABEL[status]} class="ink w-bold" marginBottom={8} />{/if}
                  <wrapLayout>
                    <Chip text={e.requiresApproval ? 'Ask to go' : 'Going'} icon="check" on={status === 'going' || status === 'requested'} marginRight={8} ontap={() => !busy && rsvp('going')} />
                    <Chip text="Interested" on={status === 'interested'} marginRight={8} ontap={() => !busy && rsvp('interested')} />
                    <Chip text="Can’t go" on={status === 'declined'} ontap={() => !busy && rsvp('declined')} />
                  </wrapLayout>
                  {#if e.requiresApproval && status !== 'going'}
                    <label text="The hosts approve each guest for this event." class="caption soft" marginTop={6} textWrap={true} />
                  {/if}
                {/if}
              </stackLayout>
            </Section>
          {/if}

          {#if $notify.status === 'ready' && !e.cancelled && !past && ((d.viewer.isMember && (status === 'going' || status === 'interested' || status === 'requested')) || d.viewer.isAdmin)}
            {@const ns = localNotify ?? $notify.value}
            {@const attending = status === 'going' || status === 'interested' || status === 'requested'}
            <Section title="Notifications" marginTop={16}>
              {#if attending}
                <NotifyLevelRow title="Changes to this event" description="It is changed or cancelled, or a host answers your request to come." level={ns.updates} onchange={(l: NotifyLevel) => saveNotify({ ...ns, updates: l })} />
                <stackLayout padding="8 16">
                  <label text="Reminder" class="ink w-semibold" accessibilityHidden={true} />
                  <label text="How long before it starts" class="caption soft" marginTop={2} accessibilityHidden={true} />
                  <wrapLayout marginTop={6}>
                    {#each REMIND_LABELS as r (r.value)}
                      <Chip text={r.label} on={ns.remindBefore === r.value} a11y={r.value === 0 ? 'No reminder' : `Reminder ${r.label} before`} marginRight={8} marginBottom={6}
                        ontap={() => ns.remindBefore !== r.value && saveNotify({ ...ns, remindBefore: r.value })} />
                    {/each}
                  </wrapLayout>
                </stackLayout>
              {/if}
              {#if d.viewer.isAdmin}
                <NotifyLevelRow title="New RSVPs" description="Someone says they are going or interested." level={ns.rsvps} onchange={(l: NotifyLevel) => saveNotify({ ...ns, rsvps: l })} />
              {/if}
            </Section>
          {/if}

          {#if d.ticket && status === 'going' && !e.cancelled}
            <Section title="Your ticket" marginTop={16}>
              <Ticket code={d.ticket.code} name={d.viewer.name} eventName={e.name} margin="0 16" />
              <label text="Show this at the door. It works offline." class="caption soft center" marginTop={6} />
            </Section>
          {/if}

          {#if e.description}
            <Section title="About" marginTop={16}>
              <RichText text={e.description} facets={[]} {onlink} margin="0 16" />
            </Section>
          {/if}

          <Section title="Guests" marginTop={16}>
            {#if d.attendees === null}
              <label text="The hosts keep the guest list private for this event." class="soft" textWrap={true} margin="0 16" />
            {:else if d.attendees.length === 0}
              <label text="No one has RSVPed yet." class="soft" margin="0 16" />
            {:else}
              {#each d.attendees as a (a.rsvp.id)}
                <gridLayout rows="auto" columns="auto, *, auto" class="row" ontap={() => onperson(a.user.did)} accessible={true} accessibilityLabel={`${a.user.displayName}, ${a.rsvp.status}`}>
                  <Avatar col={0} name={a.user.displayName} id={a.user.did} src={a.user.avatarUrl} size={36} />
                  <label col={1} text={a.user.displayName} class="ink" marginLeft={12} verticalAlignment="middle" />
                  <label col={2} text={a.rsvp.status === 'going' ? 'Going' : a.rsvp.status === 'interested' ? 'Interested' : a.rsvp.status === 'requested' ? 'Asked' : 'Not going'} class="caption soft" verticalAlignment="middle" />
                </gridLayout>
              {/each}
            {/if}
          </Section>

          {#if d.viewer.isAdmin}
            <Section title="Hosting" marginTop={16}>
              <stackLayout padding="0 16">
                <Button text="Check people in" variant="soft" ontap={onscan} />
                <Button text="Manage guests" variant="quiet" marginTop={8} ontap={onadmin} />
                {#if !e.cancelled}<Button text="Cancel event" variant="danger" marginTop={8} ontap={() => oncancel().catch(toastError)} />{/if}
              </stackLayout>
            </Section>
          {/if}
        </stackLayout>
      </scrollView>
    {/snippet}
  </StateView>
</Screen>
