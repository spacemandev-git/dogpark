<!-- Running the community: for people with `manageGroup` in its home group; anyone else is told who can. -->
<script lang="ts">
  import type { CommunityGroupInfo, CommunityGroupSettings, GroupDeletionInfo } from '@dogpark/shared';
  import { communityName, currentCommunity, titled } from '#lib/social/community.svelte.ts';
  import { communityGroups, communityHome, communitySettings, deleteGroup, groupDeletions, loadHome, saveCommunitySettings } from '#lib/social/data/community.svelte.ts';
  import { messageOf } from '#lib/social/errors.ts';
  import CommunityAdminScreen from '#lib/social/screens/CommunityAdminScreen.svelte';
  import { communitySettingsUrl } from '#lib/social/site.ts';
  import type { LoadStatus } from '#lib/social/types.ts';
  import EmptyState from '#lib/social/ui/EmptyState.svelte';
  import Skeleton from '#lib/social/ui/Skeleton.svelte';
  import { toasts } from '#lib/social/ui/toast.svelte.ts';

  const site = $derived(currentCommunity());
  const settingsUrl = $derived(site ? communitySettingsUrl(site) : '/');
  const settingsHost = $derived(site ? new URL(site.platformOrigin).host : '');

  let groups = $state<CommunityGroupInfo[]>([]);
  let next = $state<string | null>(null);
  let groupsStatus = $state<LoadStatus>('loading');
  let loadingMore = $state(false);
  let deletions = $state<GroupDeletionInfo[]>([]);
  let deletionsStatus = $state<LoadStatus>('loading');
  let settings = $state<CommunityGroupSettings | null>(null);
  let savingSettings = $state(false);
  let started = false;

  async function loadGroups() {
    groupsStatus = 'loading';
    try {
      const page = await communityGroups();
      groups = page.groups;
      next = page.next;
      groupsStatus = 'ready';
    } catch {
      groupsStatus = 'error';
    }
  }

  async function loadDeletions() {
    deletionsStatus = 'loading';
    try {
      deletions = await groupDeletions();
      deletionsStatus = 'ready';
    } catch {
      deletionsStatus = 'error';
    }
  }

  async function loadSettings() {
    try {
      settings = await communitySettings();
    } catch (e) {
      toasts.show(messageOf(e), 'danger');
    }
  }

  function loadAll() {
    void loadGroups();
    void loadDeletions();
    if (!settings) void loadSettings();
  }

  $effect(() => {
    if (communityHome.status === 'idle') void loadHome();
    if (communityHome.runs && !started) {
      started = true;
      loadAll();
    }
  });

  async function loadMore() {
    if (!next) return;
    loadingMore = true;
    try {
      const page = await communityGroups(next);
      const seen = new Set(groups.map((g) => g.did));
      groups = [...groups, ...page.groups.filter((g) => !seen.has(g.did))];
      next = page.next;
    } catch (e) {
      toasts.show(messageOf(e), 'danger');
    } finally {
      loadingMore = false;
    }
  }

  async function changeSettings(value: CommunityGroupSettings) {
    const before = settings;
    settings = value;
    savingSettings = true;
    try {
      await saveCommunitySettings(value);
      toasts.show('Saved.', 'success');
    } catch (e) {
      settings = before;
      toasts.show(messageOf(e), 'danger');
    } finally {
      savingSettings = false;
    }
  }

  async function remove(group: CommunityGroupInfo, reason: string) {
    await deleteGroup(group.did, reason);
    groups = groups.filter((g) => g.did !== group.did);
    toasts.show(`${group.name} was deleted.`, 'success');
    void loadDeletions();
  }
</script>

<svelte:head><title>{titled(`Run ${communityName()}`)}</title></svelte:head>

{#if communityHome.status === 'idle' || communityHome.status === 'loading'}
  <Skeleton lines={4} />
{:else if !communityHome.runs}
  <EmptyState icon="crown" title="Only the people who run {communityName()} see this" body="Its groups, and who may start them, are looked after by the admins of {communityName()}. Ask one of them if something needs changing." />
{:else}
  <CommunityAdminScreen
    communityName={communityName()}
    {settingsUrl}
    {settingsHost}
    {groups}
    {groupsStatus}
    hasMore={next !== null}
    {loadingMore}
    {deletions}
    {deletionsStatus}
    {settings}
    {savingSettings}
    onloadmore={loadMore}
    onretry={loadAll}
    onsettings={changeSettings}
    ondelete={remove}
  />
{/if}
