<!--
  One open channel. Its data is made once, when it opens, so the unread divider stays where the
  person's read marker was then; the marker itself follows the newest message while the page is
  visible, which clears the channel's unread count for this person everywhere.
-->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import { groupHome } from '#lib/social/data/remote.svelte.ts';
  import ChannelScreen from '#lib/social/screens/ChannelScreen.svelte';
  import type { ChannelRow } from '@dogpark/index';
  import type { GroupView } from '#lib/social/types.ts';
  import { channelData } from '../data.svelte.ts';

  let { did, view, channel, lastReadSeq }: { did: string; view: GroupView; channel: ChannelRow; lastReadSeq: number } = $props();
  // svelte-ignore state_referenced_locally
  const data = channelData(did, () => view, channel.id, lastReadSeq);
  const home = groupHome();
  let visible = $state(document.visibilityState === 'visible');

  $effect(() => {
    const seq = data.newestSeq;
    if (visible && seq > 0) home.client.channels.markRead(channel.id, seq).catch(() => {});
  });
</script>

<svelte:document onvisibilitychange={() => (visible = document.visibilityState === 'visible')} />
<svelte:head><title>{titled(`#${data.channel?.name ?? channel.name}`)}</title></svelte:head>
<ChannelScreen {...data} channel={data.channel ?? channel} />
