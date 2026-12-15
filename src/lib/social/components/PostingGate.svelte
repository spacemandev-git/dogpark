<!--
  What a composer shows instead of its editor when the viewer may not write in a group: why (the
  group's area against their last location), and the one thing they can do about it, which is to
  share or update their location. Once it is shared the group view updates and this goes away.
-->
<script lang="ts">
  import Banner from '../ui/Banner.svelte';
  import Button from '../ui/Button.svelte';
  import { locationProblem, useLocation } from '../location.ts';
  import type { Posting } from '../types.ts';

  interface Props {
    posting: Posting;
  }

  let { posting }: Props = $props();
  const kit = useLocation();
  let busy = $state(false);
  let problem = $state<string | null>(null);
  /** Set after a share that worked but left the person outside: say so, or the button seems to do nothing. */
  let stillOutside = $state(false);

  const TITLES = {
    noLocation: 'Share your location to write here',
    outsideArea: 'You’re outside this group’s area',
    notMember: 'You can’t write in this group',
  } as const;
  const title = $derived(TITLES[posting.reason ?? 'notMember']);
  const canLocate = $derived(!!kit && (posting.reason === 'noLocation' || posting.reason === 'outsideArea'));

  async function share() {
    if (!kit) return;
    busy = true;
    problem = null;
    stillOutside = false;
    try {
      const outcome = await kit.share();
      problem = locationProblem(outcome);
      stillOutside = outcome === 'shared';
    } catch {
      problem = 'Your location could not be saved. Check your connection and try again.';
    } finally {
      busy = false;
    }
  }
</script>

<Banner tone="warning" {title} icon="pin">
  <p>{posting.message ?? 'You can read this group, but not write in it.'}</p>
  {#if stillOutside && posting.reason === 'outsideArea'}
    <p class="note" role="status">Your location is updated, and it is still outside this group’s area.</p>
  {/if}
  {#if problem}<p class="note" role="alert">{problem}</p>{/if}
  {#snippet action()}
    {#if canLocate}
      <Button size="sm" variant="secondary" icon="pin" loading={busy} onclick={share}>
        {posting.reason === 'noLocation' ? 'Share my location' : 'Update my location'}
      </Button>
    {/if}
  {/snippet}
</Banner>

<style>
  .note {
    margin-top: var(--space-xs);
    font-weight: var(--weight-bold);
  }
</style>
