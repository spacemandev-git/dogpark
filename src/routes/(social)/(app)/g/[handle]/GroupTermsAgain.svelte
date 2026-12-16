<!-- Shown in place of a group elsewhere when its home's terms changed since the person agreed. -->
<script lang="ts">
  import type { FederationTerms, RemoteGroup } from '@dogpark/shared';
  import HomeTerms from '#lib/social/components/HomeTerms.svelte';
  import { addRemoteGroup, lookupRemote } from '#lib/social/data/remote.svelte.ts';
  import { messageOf } from '#lib/social/errors.ts';
  import InlineError from '#lib/social/ui/InlineError.svelte';
  import Skeleton from '#lib/social/ui/Skeleton.svelte';
  import { retryHome } from './data.svelte.ts';

  let { group }: { group: RemoteGroup } = $props();
  let terms = $state<FederationTerms | null>(null);
  let problem = $state<string | null>(null);
  let busy = $state(false);

  async function load() {
    problem = null;
    try {
      const found = await lookupRemote(group.home);
      terms = found.terms;
      // Nothing left to agree to: the terms were accepted elsewhere meanwhile.
      if (!terms) await retryHome(group.home);
    } catch (error) {
      problem = messageOf(error);
    }
  }
  $effect(() => {
    void group.home;
    void load();
  });

  async function agree() {
    if (!terms) return;
    busy = true;
    problem = null;
    try {
      // Adding again records the version agreed to; the group stays in the list as it was.
      await addRemoteGroup({ home: group.home, did: group.did, terms: terms.version });
      await retryHome(group.home);
    } catch (error) {
      problem = messageOf(error);
    } finally {
      busy = false;
    }
  }
</script>

<section class="again stack" aria-labelledby="terms-again-title">
  <h2 id="terms-again-title">{group.name}</h2>
  {#if terms}
    <HomeTerms home={group.home} homeName={group.homeName} {terms} changed {busy} onagree={agree} />
  {:else if !problem}
    <Skeleton lines={3} />
  {/if}
  {#if problem}<InlineError message={problem} onretry={load} />{/if}
</section>

<style>
  .again {
    max-width: 640px;
    padding: var(--space-lg);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    background: var(--surface);
  }
</style>
