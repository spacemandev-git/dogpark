<!-- A group channel, found by the space key in its URL among the channels the viewer may use. -->
<script lang="ts">
  import EmptyState from '#lib/social/ui/EmptyState.svelte';
  import Skeleton from '#lib/social/ui/Skeleton.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';
  import { channelBySkey } from '../data.svelte.ts';
  import ChannelPage from './ChannelPage.svelte';

  let { params }: PageProps = $props();
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {@const found = channelBySkey(did, params.skey)}
    {#if found.state === 'loading'}
      <div class="stack" aria-busy="true" aria-label="Loading channel"><Skeleton width="40%" height="28px" /><Skeleton lines={4} /></div>
    {:else if found.state === 'notFound'}
      <EmptyState icon="hash" title="Channel not found" body="It may have been deleted, or it's limited to roles you don't have." />
    {:else}
      {#key found.channel.id}<ChannelPage {did} {view} channel={found.channel} lastReadSeq={found.lastReadSeq} />{/key}
    {/if}
  {/snippet}
</GroupGate>
