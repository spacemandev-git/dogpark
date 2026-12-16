<!-- The group page frame (header, join state, tabs) around the Posts, Events, Channels, Members and About tabs. -->
<script lang="ts">
  import { communityName, titled } from '#lib/social/community.svelte.ts';
  import GroupStanding from '#lib/social/components/GroupStanding.svelte';
  import { page } from '$app/state';
  import GroupFrame from '#lib/social/screens/group/GroupFrame.svelte';
  import type { LayoutProps } from './$types';
  import GroupGate from '../GroupGate.svelte';
  import { groupFrameData, groupPage } from '../data.svelte.ts';

  let { params, children: tabBody }: LayoutProps = $props();
  const current = $derived(groupPage(params.handle));
  const frame = groupFrameData(() => (current.state === 'ready' ? current.did : ''));
  const tab = $derived.by(() => {
    const last = page.route.id?.split('/').at(-1);
    return last === 'events' || last === 'channels' || last === 'members' || last === 'about' ? last : 'posts';
  });
</script>

<svelte:head><title>{titled(`${current.state === 'ready' ? current.view.group.name : 'Group'}`)}</title></svelte:head>
<GroupGate handle={params.handle}>
  {#snippet children({ did, view })}
    <GroupFrame {view} {tab} {...frame}>
      {#snippet standing()}<GroupStanding groupDid={did} communityName={communityName()} managesThere={current.state === 'ready' && current.managesThere} />{/snippet}
      {@render tabBody()}
    </GroupFrame>
  {/snippet}
</GroupGate>
