<!-- A post with its comment thread. -->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import PostScreen from '#lib/social/screens/PostScreen.svelte';
  import type { PageProps } from './$types';
  import GroupGate from '../../../GroupGate.svelte';
  import { postData } from './data.svelte.ts';

  let { params }: PageProps = $props();
</script>

<svelte:head><title>{titled('Post')}</title></svelte:head>
<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    {#key `${did}/${params.author}/${params.rkey}`}
      {@const data = postData(did, () => view, params.author, params.rkey)}
      <PostScreen {...data} />
    {/key}
  {/snippet}
</GroupGate>
