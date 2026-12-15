<!-- The Chats tab on phones: the same chats and channels list the wide layout shows in its sidebar. -->
<script lang="ts">
  import ChatsChannelsPanel from '../components/ChatsChannelsPanel.svelte';
  import PageHeader from '../components/PageHeader.svelte';
  import type { ChannelPreview, ChatPreview, LoadStatus } from '../types.ts';

  interface Props {
    chats: readonly ChatPreview[];
    channels: readonly ChannelPreview[];
    status: LoadStatus;
    now?: number;
    onretry: () => void;
  }

  let { chats, channels, status, now, onretry }: Props = $props();
</script>

<PageHeader title="Chats and channels" />
<ChatsChannelsPanel {chats} {channels} {status} {now} {onretry} />
