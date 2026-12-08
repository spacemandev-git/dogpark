<!--
  Guest management for hosts: everyone who RSVPed, who is checked in, and the requests waiting on an
  event that needs approval.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { Attendee, EventAdminData, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Segmented from '../../ui/Segmented.svelte';
  import EmptyState from '../../ui/EmptyState.svelte';
  import Button from '../../ui/Button.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import { clockTime } from '../../lib/format.ts';
  import { toastError } from '../../ui/toast.ts';

  let { source, onretry, ondecide, onundo, onscan, onperson }: {
    source: Source<EventAdminData>;
    onretry: () => void;
    ondecide: (attendeeDid: string, accept: boolean) => Promise<void>;
    onundo: (attendeeDid: string) => Promise<void>;
    onscan: () => void;
    onperson: (did: string) => void;
  } = $props();

  let view = $state(0);
  let changed = $state<Record<string, { status?: string; checkedInAt?: number }>>({});

  async function decide(a: Attendee, accept: boolean) {
    try {
      await ondecide(a.user.did, accept);
      changed = { ...changed, [a.user.did]: { ...changed[a.user.did], status: accept ? 'going' : 'declined' } };
    } catch (e) {
      toastError(e);
    }
  }

  async function undo(a: Attendee) {
    try {
      await onundo(a.user.did);
      changed = { ...changed, [a.user.did]: { ...changed[a.user.did], checkedInAt: 0 } };
    } catch (e) {
      toastError(e);
    }
  }
</script>

<Screen title="Guests" subtitle={$source.status === 'ready' ? $source.value.item.event.name : ''} actions={[{ icon: 'qrScan', label: 'Scan tickets', ontap: onscan }]}>
  <StateView state={$source} skeleton="list" {onretry}>
    {#snippet ready(d: EventAdminData)}
      {@const all = d.attendees.map((a) => ({ ...a, rsvp: { ...a.rsvp, ...changed[a.user.did] } }))}
      {@const requested = all.filter((a) => a.rsvp.status === 'requested')}
      {@const going = all.filter((a) => a.rsvp.status === 'going')}
      {@const other = all.filter((a) => a.rsvp.status === 'interested' || a.rsvp.status === 'declined')}
      {@const lists = [going, requested, other]}
      {@const here = going.filter((a) => a.rsvp.checkedInAt).length}
      <gridLayout rows="auto, auto, *">
        <label row={0} text={`${here} of ${going.length} going are checked in`} class="soft" margin="0 16 8 16" />
        <Segmented row={1} items={[`Going ${going.length}`, `Requests ${requested.length}`, `Others ${other.length}`]} bind:selected={view} margin="0 12 8 12" />
        {#if lists[view]!.length === 0}
          <EmptyState row={2} icon="groups" title={['No one is going yet', 'No requests waiting', 'No other replies'][view]!} />
        {:else}
          <scrollView row={2}>
            <stackLayout paddingBottom={24}>
              {#each lists[view]! as a (a.rsvp.id)}
                <gridLayout rows="auto" columns="auto, *, auto" class="row">
                  <!-- The row holds buttons, so the avatar and name open the person on their own. -->
                  <Avatar col={0} name={a.user.displayName} id={a.user.did} src={a.user.avatarUrl} size={40} ontap={() => onperson(a.user.did)} />
                  <stackLayout col={1} marginLeft={12} verticalAlignment="middle" accessible={true} accessibilityRole={AccessibilityRole.Button} accessibilityLabel={a.user.displayName} ontap={() => onperson(a.user.did)}>
                    <label text={a.user.displayName} class="ink w-bold" />
                    <label text={a.rsvp.checkedInAt ? `Checked in at ${clockTime(a.rsvp.checkedInAt)}` : a.rsvp.status === 'requested' ? 'Asked to go' : a.rsvp.status === 'going' ? 'Not checked in' : a.rsvp.status === 'interested' ? 'Interested' : 'Not going'} class="caption {a.rsvp.checkedInAt ? 'success' : 'soft'}" />
                  </stackLayout>
                  {#if a.rsvp.status === 'requested'}
                    <stackLayout col={2} orientation="horizontal">
                      <Button text="Decline" size="sm" variant="quiet" ontap={() => decide(a, false)} />
                      <Button text="Accept" size="sm" marginLeft={6} ontap={() => decide(a, true)} />
                    </stackLayout>
                  {:else if a.rsvp.checkedInAt}
                    <Button col={2} text="Undo" size="sm" variant="quiet" ontap={() => undo(a)} />
                  {/if}
                </gridLayout>
              {/each}
            </stackLayout>
          </scrollView>
        {/if}
      </gridLayout>
    {/snippet}
  </StateView>
</Screen>
