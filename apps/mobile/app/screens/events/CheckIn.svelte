<!--
  Check-in at the door: the camera reads a ticket's QR code, or the host types the code. Each result
  stays on screen until the next scan: checked in, already checked in (and when), or not a ticket.
-->
<script lang="ts">
  import { AccessibilityLiveRegion } from '@nativescript/core';
  import type { CheckInOutcome } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import Field from '../../ui/Field.svelte';
  import Button from '../../ui/Button.svelte';
  import Avatar from '../../ui/Avatar.svelte';
  import Icon from '../../ui/Icon.svelte';
  import ScannerView from '../../components/ScannerView.svelte';
  import { clockTime } from '../../lib/format.ts';
  import { hasCamera } from '../../lib/native/camera-permission.ts';

  let { oncheckin, onundo }: {
    oncheckin: (code: string) => Promise<CheckInOutcome>;
    onundo: (eventUri: string, attendeeDid: string) => Promise<void>;
  } = $props();

  // A phone with no camera (the iOS simulator, some tablets) can only take typed codes.
  const camera = hasCamera();
  let manual = $state(!camera);
  let code = $state('');
  let busy = $state(false);
  let result = $state<CheckInOutcome | null>(null);
  let failure = $state('');
  let count = $state(0);

  async function check(value: string) {
    if (busy || !value.trim()) return;
    busy = true;
    failure = '';
    try {
      result = await oncheckin(value.trim());
      if (result.kind === 'checkedIn') count += 1;
      code = '';
    } catch (e) {
      failure = e instanceof Error ? e.message : 'Could not check the ticket. Try again.';
    } finally {
      busy = false;
    }
  }

  async function undo() {
    if (result?.kind !== 'checkedIn') return;
    try {
      await onundo(result.result.eventUri, result.result.attendee.did);
      count = Math.max(0, count - 1);
      result = null;
    } catch (e) {
      failure = e instanceof Error ? e.message : 'Could not undo.';
    }
  }
</script>

<Screen title="Check in" subtitle={count ? `${count} checked in on this phone` : camera ? 'Scan a ticket' : 'Type a ticket code'}
  actions={camera ? [{ icon: manual ? 'qrScan' : 'edit', label: manual ? 'Scan with camera' : 'Type a code', ontap: () => (manual = !manual) }] : []}>
  <gridLayout rows="*, auto">
    {#if manual}
      <stackLayout row={0} padding={16}>
        <!-- The code is a signed token and case matters, so nothing here may change what is typed. -->
        <Field label="Ticket code" bind:value={code} autocapitalize="none" autocorrect={false} hint="Paste or type the whole code" returnKey="go" onreturn={() => check(code.trim())}
          help="The whole code is under the QR code on the guest’s ticket. They can copy it and send it to you." />
        <Button text="Check in" busy={busy} disabled={!code.trim()} marginTop={12} ontap={() => check(code.trim())} />
      </stackLayout>
    {:else}
      <ScannerView row={0} paused={busy} oncode={check} />
    {/if}

    <stackLayout row={1} padding={16} accessibilityLiveRegion={AccessibilityLiveRegion.Assertive}>
      {#if failure}
        <gridLayout rows="auto" columns="auto, *" class="alert alert-error">
          <Icon col={0} name="error" />
          <label col={1} text={failure} textWrap={true} marginLeft={8} />
        </gridLayout>
      {:else if result?.kind === 'checkedIn'}
        <!-- Only the text is one accessible element: on iOS an accessible container hides Undo from VoiceOver. -->
        <gridLayout rows="auto" columns="auto, *, auto" class="alert alert-ok">
          <Avatar col={0} name={result.result.attendee.displayName} id={result.result.attendee.did} src={result.result.attendee.avatarUrl} size={48} accessibilityHidden={true} />
          <stackLayout col={1} marginLeft={12} verticalAlignment="middle" accessible={true} accessibilityLabel={`${result.result.attendee.displayName} checked in`}>
            <label text="Checked in" class="h3" />
            <label text={result.result.attendee.displayName} textWrap={true} />
          </stackLayout>
          <Button col={2} text="Undo" size="sm" variant="quiet" ontap={undo} />
        </gridLayout>
      {:else if result?.kind === 'already'}
        <gridLayout rows="auto" columns="auto, *" class="alert alert-warn" accessible={true}>
          <Avatar col={0} name={result.result.attendee.displayName} id={result.result.attendee.did} src={result.result.attendee.avatarUrl} size={48} />
          <stackLayout col={1} marginLeft={12} verticalAlignment="middle">
            <label text="Already checked in" class="h3" />
            <label text={`${result.result.attendee.displayName} was checked in at ${clockTime(result.result.alreadyCheckedInAt ?? result.result.checkedInAt)}.`} textWrap={true} />
          </stackLayout>
        </gridLayout>
      {:else if result?.kind === 'invalid'}
        <gridLayout rows="auto" columns="auto, *" class="alert alert-error" accessible={true}>
          <Icon col={0} name="block" />
          <stackLayout col={1} marginLeft={8}>
            <label text="Not a valid ticket" class="h3" />
            <label text={result.message} textWrap={true} />
          </stackLayout>
        </gridLayout>
      {:else}
        <label text={manual ? 'Enter the code from a guest’s ticket.' : 'Point the camera at a guest’s QR ticket, or tap the pencil to type its code.'} class="soft center" textWrap={true} />
      {/if}
    </stackLayout>
  </gridLayout>
</Screen>
