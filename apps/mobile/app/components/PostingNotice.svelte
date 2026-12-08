<!--
  Shown in place of a composer when the viewer may read a group but not write in it: why, and, when
  the reason is the group's area, a button to share (or update) their location. Sharing updates
  the posting decision live, so the composer comes back by itself once they are inside the area.
-->
<script lang="ts">
  import type { ShareLocationResult } from '@dogpark/client-core';
  import type { Posting } from '../data/types.ts';
  import InlineError from '../ui/InlineError.svelte';
  import Button from '../ui/Button.svelte';
  import { toast, toastError } from '../ui/toast.ts';
  import { explainLocationFailure } from '../ui/location.ts';

  let {
    posting,
    onsharelocation,
    onopensettings,
    ...rest
  }: {
    posting: Posting;
    onsharelocation: () => Promise<ShareLocationResult>;
    onopensettings: () => void;
    [key: string]: unknown;
  } = $props();

  let busy = $state(false);
  const action = $derived(posting.reason === 'noLocation' ? 'Share my location' : posting.reason === 'outsideArea' ? 'Update my location' : '');

  async function share() {
    busy = true;
    try {
      const result = await onsharelocation();
      if (result === 'shared') toast('Location updated');
      else await explainLocationFailure(result, onopensettings);
    } catch (e) {
      toastError(e);
    } finally {
      busy = false;
    }
  }
</script>

<stackLayout {...rest}>
  <InlineError kind="warn" text={posting.message ?? 'You cannot write in this group.'} />
  {#if action}
    <Button text={action} variant="soft" size="sm" marginTop={8} {busy} hint="Checks where you are against this group's area" ontap={share} />
  {/if}
</stackLayout>
