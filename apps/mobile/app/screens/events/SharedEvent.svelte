<!--
  An event opened from a share link (dogpark.space/e/<token>). The person may not be in the group,
  so it shows the event's public details and lets them RSVP through the link.
-->
<script lang="ts">
  import type { RsvpStatus } from '@dogpark/shared';
  import type { SharedEventData, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Chip from '../../ui/Chip.svelte';
  import Icon from '../../ui/Icon.svelte';
  import Button from '../../ui/Button.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import RichText from '../../ui/RichText.svelte';
  import DateTile from '../../components/DateTile.svelte';
  import { eventWhen } from '../../lib/format.ts';
  import { toast, toastError } from '../../ui/toast.ts';

  let { source, onretry, onrsvp, ongroup, onlink, onopenevent }: {
    source: Source<SharedEventData>;
    onretry: () => void;
    onrsvp: (status: Exclude<RsvpStatus, 'requested'>) => Promise<RsvpStatus>;
    ongroup: (did: string) => void;
    onlink: (url: string) => void;
    onopenevent: (uri: string) => void;
  } = $props();

  let mine = $state<RsvpStatus | null | undefined>(undefined);

  async function rsvp(s: Exclude<RsvpStatus, 'requested'>) {
    try {
      mine = await onrsvp(s);
      toast(mine === 'requested' ? 'Request sent to the hosts' : 'RSVP saved');
    } catch (e) {
      toastError(e);
    }
  }
</script>

<Screen title="Event invite" lead="close">
  <StateView state={$source} skeleton="detail" {onretry}>
    {#snippet ready(d: SharedEventData)}
      {@const e = d.item.event}
      {@const status = mine === undefined ? d.viewer.rsvp : mine}
      <scrollView>
        <stackLayout padding="0 16 32 16">
          <gridLayout rows="auto" columns="auto, *">
            <DateTile col={0} at={e.startsAt} timeZone={e.timezone} cancelled={e.cancelled} />
            <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
              <label text={e.name} class="h2 ink" textWrap={true} />
              <label text={`Hosted by ${d.item.group.name}`} class="soft" />
            </stackLayout>
          </gridLayout>
          {#if e.cancelled}<InlineError text="This event was cancelled." marginTop={12} />{/if}
          <gridLayout rows="auto" columns="auto, *" marginTop={16}>
            <Icon col={0} name="schedule" class="soft" />
            <label col={1} text={eventWhen(e.startsAt, e.endsAt, e.timezone)} class="ink" textWrap={true} marginLeft={12} />
          </gridLayout>
          {#if d.item.location}
            <gridLayout rows="auto" columns="auto, *" marginTop={12}>
              <Icon col={0} name="place" class="soft" />
              <label col={1} text={[d.item.location.name, d.item.location.address].filter(Boolean).join(', ')} class="ink" textWrap={true} marginLeft={12} />
            </gridLayout>
          {/if}
          {#if e.description}<RichText text={e.description} {onlink} marginTop={16} />{/if}
          {#if !e.cancelled}
            <label text="Are you going?" class="h3 ink" marginTop={24} />
            <wrapLayout marginTop={8}>
              <Chip text={e.requiresApproval ? 'Ask to go' : 'Going'} on={status === 'going' || status === 'requested'} marginRight={8} ontap={() => rsvp('going')} />
              <Chip text="Interested" on={status === 'interested'} marginRight={8} ontap={() => rsvp('interested')} />
              <Chip text="Can’t go" on={status === 'declined'} ontap={() => rsvp('declined')} />
            </wrapLayout>
            {#if status === 'requested'}<label text="The hosts will confirm your spot. You will get a notification." class="caption soft" textWrap={true} marginTop={6} />{/if}
          {/if}
          {#if d.viewer.isGroupMember}
            <Button text="Open in the group" variant="soft" marginTop={24} ontap={() => onopenevent(e.uri)} />
          {:else}
            <Button text={`About ${d.item.group.name}`} variant="ghost" marginTop={24} ontap={() => ongroup(d.item.group.did)} />
          {/if}
        </stackLayout>
      </scrollView>
    {/snippet}
  </StateView>
</Screen>
