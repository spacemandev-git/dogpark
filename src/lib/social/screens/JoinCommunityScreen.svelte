<!--
  The first thing someone sees in a community's app when they are signed in but not one of its
  members yet: what the community is, and joining it (or asking to, or learning that it is by
  invitation). "Not now" lets them look around first; they are asked again on their next visit.
-->
<script lang="ts">
  import type { GroupPreview } from '@dogpark/shared';
  import { joinCommunity } from '../data/community.svelte.ts';
  import { limitNotice, messageOf, type LimitNotice as Notice } from '../errors.ts';
  import { plural } from '../format.ts';
  import { iconUrl, type CommunitySiteView } from '../site.ts';
  import Button from '../ui/Button.svelte';
  import TextArea from '../ui/TextArea.svelte';
  import LimitNotice from '../components/LimitNotice.svelte';

  let { site, preview, onlater }: { site: CommunitySiteView; preview: GroupPreview; onlater: () => void } = $props();

  let message = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let limit = $state<Notice | null>(null);

  const policy = $derived(preview.group.joinPolicy);
  const pending = $derived(preview.viewer.status === 'pending');
  const invited = $derived(preview.viewer.status === 'invited');

  async function join() {
    busy = true;
    error = null;
    limit = null;
    try {
      await joinCommunity(policy === 'approval' && !invited ? message.trim() || undefined : undefined);
    } catch (e) {
      limit = limitNotice(e);
      if (!limit) error = messageOf(e);
    } finally {
      busy = false;
    }
  }
</script>

<main id="main" class="join">
  <div class="card">
    <img src={iconUrl(site.iconTag, 512)} alt="" width="88" height="88" />
    <h1>Welcome to {site.name}</h1>
    {#if site.description || preview.group.description}<p class="lead">{site.description || preview.group.description}</p>{/if}
    <p class="muted">{plural(preview.group.memberCount, 'member')}</p>

    {#if pending}
      <p class="status">You asked to join {site.name}. The people who run it will see your request; you’ll get a notification when they answer.</p>
      <Button variant="primary" onclick={onlater}>Look around meanwhile</Button>
    {:else if policy === 'invite' && !invited}
      <p class="status">{site.name} takes new members by invitation. Ask someone who runs it to invite you.</p>
      <Button variant="primary" onclick={onlater}>Look around</Button>
    {:else}
      {#if policy === 'approval' && !invited}
        <p>The people who run {site.name} say yes to new members. Tell them a little about yourself if you like.</p>
        <TextArea label="Message to the people who run {site.name} (optional)" bind:value={message} maxlength={500} rows={3} />
      {/if}
      {#if limit}<LimitNotice notice={limit} />{/if}
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <div class="actions">
        <Button variant="primary" loading={busy} onclick={join}>
          {policy === 'approval' && !invited ? `Ask to join ${site.name}` : `Join ${site.name}`}
        </Button>
        <Button variant="ghost" onclick={onlater}>Not now</Button>
      </div>
    {/if}
  </div>
</main>

<style>
  .join {
    min-height: 100dvh;
    display: grid;
    place-items: center;
    padding: var(--space-xl) var(--space-lg);
  }
  .card {
    width: 100%;
    max-width: 520px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: var(--space-md);
    padding: var(--space-xxl) var(--space-xl);
    border: 1px solid var(--line);
    border-radius: var(--radius-xl);
    background: var(--surface);
  }
  .card :global(.field) {
    width: 100%;
    text-align: left;
  }
  img {
    width: 88px;
    height: 88px;
    border-radius: 22px;
  }
  h1 {
    font-size: var(--text-xxl);
  }
  .lead {
    font-size: var(--text-lg);
  }
  .status {
    padding: var(--space-md);
    border-radius: var(--radius-md);
    background: var(--surface-alt);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: var(--space-sm);
  }
  .error {
    color: var(--danger);
  }
</style>
