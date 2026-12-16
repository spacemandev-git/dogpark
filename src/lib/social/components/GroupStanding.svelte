<!--
  Where a group stands in this community's app, under its header, when it is not one of the
  community's own: a group of another community reached by a link ("Add to <community>"), or one
  the person already added (where it comes from, and taking it off this app's lists). A group of
  another deployment says where it lives, and links to its own app for running it.
-->
<script lang="ts">
  import type { GroupPreview } from '@dogpark/shared';
  import { addGroup, removeAddedGroup } from '../data/community.svelte.ts';
  import { goto } from '$app/navigation';
  import { social } from '../data/client.ts';
  import { groupHome, manageUrl, removeRemoteGroup, whereItLives } from '../data/remote.svelte.ts';
  import { messageOf } from '../errors.ts';
  import Button from '../ui/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import { toasts } from '../ui/toast.svelte.ts';

  let { groupDid, communityName, managesThere = false }: { groupDid: string; communityName: string; managesThere?: boolean } = $props();
  const home = groupHome();

  let preview = $state<GroupPreview | null>(null);
  let busy = $state(false);

  $effect(() => {
    const did = groupDid;
    preview = null;
    // A group elsewhere is not in this app's index, which has nothing to say about it.
    if (home.remote) return;
    social.groups.preview(did).then(
      (p) => {
        if (did === groupDid) preview = p;
      },
      () => undefined,
    );
  });

  const standing = $derived(preview?.viewer.inCommunity ?? 'own');
  const from = $derived(preview?.group.community?.name ?? null);

  async function change(add: boolean) {
    if (!preview) return;
    busy = true;
    try {
      if (add) await addGroup(preview.group.did);
      else await removeAddedGroup(preview.group.did);
      preview = await social.groups.preview(preview.group.did);
      toasts.show(add ? `${preview.group.name} now shows in ${communityName}.` : `${preview.group.name} no longer shows in ${communityName}.`, 'success');
    } catch (e) {
      toasts.show(messageOf(e), 'danger');
    } finally {
      busy = false;
    }
  }

  async function removeRemote(did: string, name: string) {
    busy = true;
    try {
      await removeRemoteGroup(did);
      toasts.show(`${name} no longer shows in ${communityName}.`, 'success');
      await goto('/groups');
    } catch (e) {
      toasts.show(messageOf(e), 'danger');
    } finally {
      busy = false;
    }
  }
</script>

{#snippet remoteStanding(remote: NonNullable<typeof home.remote>)}
  <div class="standing quiet">
    <Icon name="globe" size={20} />
    <p>{whereItLives(remote)}. You added it to {communityName}.</p>
    {#if managesThere}<Button size="sm" href={manageUrl(remote)} icon="settings">Manage in {remote.community?.name ?? remote.homeName}</Button>{/if}
    <Button size="sm" variant="ghost" loading={busy} onclick={() => removeRemote(remote.did, remote.name)}>Remove from {communityName}</Button>
  </div>
{/snippet}

{#if home.remote}
  {@render remoteStanding(home.remote)}
{:else if preview && standing === 'outside'}
  <div class="standing" role="status">
    <Icon name="globe" size={20} />
    <p>{preview.group.name} is {from ? `a group of ${from}` : 'not part of any community'}. Add it to {communityName} to keep it with your groups here.</p>
    <Button size="sm" variant="primary" loading={busy} onclick={() => change(true)}>Add to {communityName}</Button>
  </div>
{:else if preview && standing === 'added'}
  <div class="standing quiet">
    <Icon name="globe" size={20} />
    <p>{from ? `From ${from}.` : 'From outside any community.'} You added it to {communityName}.</p>
    <Button size="sm" variant="ghost" loading={busy} onclick={() => change(false)}>Remove from {communityName}</Button>
  </div>
{/if}

<style>
  .standing {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm) var(--space-md);
    padding: var(--space-md) var(--space-lg);
    border-radius: var(--radius-lg);
    background: var(--primary);
    color: var(--primary-ink);
  }
  .standing p {
    flex: 1 1 240px;
  }
  .quiet {
    background: var(--surface-alt);
    color: var(--ink);
  }
</style>
