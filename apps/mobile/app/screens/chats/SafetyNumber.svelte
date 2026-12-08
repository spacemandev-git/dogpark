<!--
  The safety number with one person (a direct chat's other person, or a member of a group chat):
  derived from both people's public keys, so if it matches on both phones, no one has swapped a key
  in between. Compare it in person or over a call. When the
  other person's key changed since this phone first saw it, says so and lets the person trust the
  new one after comparing.
-->
<script lang="ts">
  import type { SafetyData, Source } from '../../data/types.ts';
  import Screen from '../../ui/Screen.svelte';
  import StateView from '../../ui/StateView.svelte';
  import Icon from '../../ui/Icon.svelte';
  import Button from '../../ui/Button.svelte';
  import InlineError from '../../ui/InlineError.svelte';
  import { toast, toastError } from '../../ui/toast.ts';

  let { source, onretry, onaccept }: {
    source: Source<SafetyData>;
    onretry: () => void;
    onaccept: (did: string, publicKey: string) => Promise<void>;
  } = $props();

  let busy = $state(false);

  async function accept(d: SafetyData) {
    busy = true;
    try {
      await onaccept(d.other.did, d.other.publicKey);
      toast(`You now trust ${d.other.name}’s new key`);
    } catch (e) {
      toastError(e);
    } finally {
      busy = false;
    }
  }
</script>

<Screen title="Safety number">
  <StateView state={$source} skeleton="list" {onretry}>
    {#snippet ready(d: SafetyData)}
      <scrollView>
        <stackLayout padding="8 24 32 24">
          <Icon name="verified" size={48} class="brand" horizontalAlignment="center" />
          <label text={`Compare these numbers with ${d.other.name}`} class="h3 ink center" textWrap={true} marginTop={12} />
          <label text="If they match on both phones, what you send them is encrypted to their key and nobody else’s. If they differ, one of you may have reinstalled the app, or someone may be in the middle." class="soft center" textWrap={true} marginTop={8} />
          {#if d.keyChanged}
            <InlineError kind="warn" text={`${d.other.name}’s chat key changed since this phone first saw it. This happens when they start over with a new key. Compare the numbers before you trust it.`} marginTop={16} />
          {/if}
          <gridLayout columns="*, *, *" rows="auto, auto, auto, auto" class="well" padding={16} marginTop={20} accessible={true} accessibilityLabel={`Safety number: ${d.groups.join(', ')}`}>
            {#each d.groups as g, i (i)}
              <label row={Math.floor(i / 3)} col={i % 3} text={g} class="h3 ink center" fontFamily="monospace" padding="8 0" />
            {/each}
          </gridLayout>
          {#if d.keyChanged}
            <Button text="The numbers match: trust the new key" marginTop={16} {busy} disabled={busy} ontap={() => accept(d)} />
          {/if}
          <label text="Dog Park trusts a person’s key the first time it sees it. Checking this number is how you make sure." class="caption faint center" textWrap={true} marginTop={16} />
        </stackLayout>
      </scrollView>
    {/snippet}
  </StateView>
</Screen>
