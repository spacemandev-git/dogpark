<!-- Admin: the moderation queue. -->
<script lang="ts">
  import ModerationScreen from '#lib/social/screens/admin/ModerationScreen.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../GroupGate.svelte';
  import { moderationData } from '../data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key did}
      {@const data = moderationData(did)}
      <ModerationScreen {view} {...data} />
    {/key}
  {/snippet}
</GroupGate>
