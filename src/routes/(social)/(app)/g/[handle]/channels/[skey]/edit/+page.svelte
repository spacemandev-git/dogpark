<!-- Edit a channel's name, description and who can read and post. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import { hasPower } from '@dogpark/shared';
  import ChannelEditorScreen from '#lib/social/screens/ChannelEditorScreen.svelte';
  import NoPermission from '#lib/social/screens/admin/NoPermission.svelte';
  import EmptyState from '#lib/social/ui/EmptyState.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../../GroupGate.svelte';
  import { channelBySkey, channelEditorData } from '../../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<svelte:head><title>{titled('Edit channel')}</title></svelte:head>
<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {@const found = channelBySkey(did, params.skey)}
    {#if found.state === 'notFound'}<EmptyState icon="hash" title="Channel not found" body="It may have been deleted." />
    {:else if !hasPower(view.powers, 'manageChannels')}<NoPermission power="manageChannels" />
    {:else if found.state === 'ready'}
      {@const channelId = found.channel.id}
      {#key channelId}
        {@const editor = channelEditorData(did, () => view.group.handle, channelId)}
        <ChannelEditorScreen {view} channel={found.channel} {...editor} />
      {/key}
    {/if}
  {/snippet}
</GroupGate>
