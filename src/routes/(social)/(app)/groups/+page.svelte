<!-- Groups: search, the person's groups, the ones they added from other communities, and the rest of the community's. -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { communityName, currentCommunity, titled } from '#lib/social/community.svelte.ts';
  import Elsewhere from '#lib/social/components/Elsewhere.svelte';
  import OutsideGroups from '#lib/social/components/OutsideGroups.svelte';
  import { addGroup, addedGroups, loadAddedGroups, lookupGroup, removeAddedGroup } from '#lib/social/data/community.svelte.ts';
  import {
    addRemoteGroup,
    holdHome,
    imageThroughApp,
    loadRemoteGroups,
    lookupRemote,
    remoteDirectory,
    remoteGroups,
    remoteUnread,
    removeRemoteGroup,
    whereItLives,
  } from '#lib/social/data/remote.svelte.ts';
  import { groupPath } from '#lib/social/paths.ts';
  import GroupsScreen from '#lib/social/screens/GroupsScreen.svelte';
  import { groupsData } from './data.svelte.ts';

  const data = groupsData();
  let query = $state('');
  // On the community's own domain, groups from elsewhere are only at its platform address.
  const elsewhere = Boolean(currentCommunity()?.elsewhere);
  onMount(() => {
    if (!elsewhere) void loadAddedGroups();
  });

  // While this list is open, each place a group lives keeps its live connection, for its unread mark.
  const homes = $derived(elsewhere ? '' : [...new Set(remoteGroups.groups.map((g) => g.home))].join(' '));
  $effect(() => {
    const releases = homes ? homes.split(' ').map(holdHome) : [];
    return () => releases.forEach((release) => release());
  });

  async function addRemote(group: { home: string; did: string; handle: string; terms: string | null }) {
    await addRemoteGroup({ home: group.home, did: group.did, terms: group.terms });
    // Adding is not joining: the group opens, with Join as for any group.
    await goto(groupPath(group.handle));
  }
</script>

<svelte:head><title>{titled('Groups')}</title></svelte:head>
<GroupsScreen bind:query {...data} communityName={communityName()} ownDomain={elsewhere}>
  {#snippet outside()}
    {#if elsewhere}
      <div class="elsewhere"><Elsewhere what="Groups from other communities" path="/groups" /></div>
    {:else}
      <OutsideGroups
        communityName={communityName()}
        groups={addedGroups.groups}
        status={addedGroups.status}
        error={addedGroups.error}
        lookup={lookupGroup}
        onadd={addGroup}
        onremove={removeAddedGroup}
        onretry={loadAddedGroups}
        remote={remoteGroups.groups}
        remoteStatus={remoteGroups.status}
        remoteError={remoteGroups.error}
        unreadOf={remoteUnread}
        whereOf={whereItLives}
        imageOf={imageThroughApp}
        directory={remoteDirectory}
        {lookupRemote}
        onaddremote={addRemote}
        onremoveremote={removeRemoteGroup}
        onretryremote={loadRemoteGroups}
      />
    {/if}
  {/snippet}
</GroupsScreen>

<style>
  .elsewhere {
    margin-bottom: var(--space-xxl);
  }
</style>
