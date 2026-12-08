<!--
  One open channel. Its data is made once, when it opens, so the unread divider stays where the
  person's read marker was then; the marker itself follows the newest message while the page is
  visible, which clears the channel's unread count for this person everywhere.
-->
<script lang="ts">
  import { dp } from '#lib/data/client.ts';
  import ChannelScreen from '#lib/screens/ChannelScreen.svelte';
  import type { ChannelRow } from '@dogpark/stdb';
  import type { GroupView } from '#lib/types.ts';
  import { channelData } from '../data.svelte.ts';

  let { did, view, channel, lastReadSeq }: { did: string; view: GroupView; channel: ChannelRow; lastReadSeq: number } = $props();
  // svelte-ignore state_referenced_locally
  const data = channelData(did, () => view, channel.id, lastReadSeq);
  let visible = $state(document.visibilityState === 'visible');

  $effect(() => {
    const seq = data.newestSeq;
    if (visible && seq > 0) dp.channels.markRead(channel.id, seq).catch(() => {});
  });
</script>

<svelte:document onvisibilitychange={() => (visible = document.visibilityState === 'visible')} />
<svelte:head><title>#{data.channel?.name ?? channel.name} · Dog Park</title></svelte:head>
<ChannelScreen {...data} channel={data.channel ?? channel} />
