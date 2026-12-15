<!-- Find groups: search, the person's groups and suggestions. -->
<script lang="ts">
  import GroupsScreen from '#lib/social/screens/GroupsScreen.svelte';
  import { groupsData } from './data.svelte.ts';

  const data = groupsData();
  let query = $state('');
</script>

<svelte:head><title>Groups · Dog Park</title></svelte:head>
<GroupsScreen bind:query {...data} />
