<!-- Create a channel. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import { hasPower } from '@dogpark/shared';
  import ChannelEditorScreen from '#lib/social/screens/ChannelEditorScreen.svelte';
  import NoPermission from '#lib/social/screens/admin/NoPermission.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';
  import { channelEditorData } from '../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<svelte:head><title>{titled('New channel')}</title></svelte:head>
<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#if !hasPower(view.powers, 'manageChannels')}<NoPermission power="manageChannels" />
    {:else}
      {#key did}
        {@const editor = channelEditorData(did, () => view.group.handle)}
        <ChannelEditorScreen {view} {...editor} />
      {/key}
    {/if}
  {/snippet}
</GroupGate>
