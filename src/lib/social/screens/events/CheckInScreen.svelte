<!-- The door: scan attendees' QR tickets (or type the code) and see a clear result for each. -->
<script lang="ts">
  import type { EventRow, GroupRow } from '@dogpark/index';
  import EmptyState from '../../ui/EmptyState.svelte';
  import PageHeader from '../../components/PageHeader.svelte';
  import QrScanner from '../../components/QrScanner.svelte';
  import { eventPath } from '../../paths.ts';
  import type { ScanResult } from '../../scan.ts';

  interface Props {
    event: EventRow;
    group: GroupRow;
    isEventAdmin: boolean;
    checkedIn: number;
    going: number;
    result: ScanResult | null;
    checking?: boolean;
    initialCamera?: 'idle' | 'denied' | 'unavailable';
    oncode: (code: string) => void;
    onnext: () => void;
  }

  let { event, group, isEventAdmin, checkedIn, going, result, checking = false, initialCamera = 'idle', oncode, onnext }: Props = $props();
</script>

<PageHeader title="Check-in" subtitle={event.name} back={{ href: eventPath(group.handle, event.uri, 'manage'), label: 'Back to attendees' }} />

{#if !isEventAdmin}
  <EmptyState icon="shield" title="Only hosts can check people in" />
{:else}
  <div class="stack">
    <p class="count" aria-live="polite"><strong>{checkedIn}</strong> of {going} going checked in</p>
    <QrScanner {result} {checking} {initialCamera} {oncode} {onnext} />
  </div>
{/if}

<style>
  .count {
    font-size: var(--text-lg);
  }
</style>
