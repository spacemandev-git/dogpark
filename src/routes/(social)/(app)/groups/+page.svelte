<!-- Groups: search, the person's groups, the ones they added from other communities, and the rest of the community's. -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { communityName, titled } from '#lib/social/community.svelte.ts';
  import OutsideGroups from '#lib/social/components/OutsideGroups.svelte';
  import { addGroup, addedGroups, loadAddedGroups, lookupGroup, removeAddedGroup } from '#lib/social/data/community.svelte.ts';
  import GroupsScreen from '#lib/social/screens/GroupsScreen.svelte';
  import { groupsData } from './data.svelte.ts';

  const data = groupsData();
  let query = $state('');
  onMount(() => void loadAddedGroups());
</script>

<svelte:head><title>{titled('Groups')}</title></svelte:head>
<GroupsScreen bind:query {...data} communityName={communityName()}>
  {#snippet outside()}
    <OutsideGroups
      communityName={communityName()}
      groups={addedGroups.groups}
      status={addedGroups.status}
      error={addedGroups.error}
      lookup={lookupGroup}
      onadd={addGroup}
      onremove={removeAddedGroup}
      onretry={loadAddedGroups}
    />
  {/snippet}
</GroupsScreen>
