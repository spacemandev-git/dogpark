<!--
  Shown in a chat while someone in it has a new encryption key this device has not accepted. The
  server publishes keys, so a new one is either the person starting over or someone standing in for
  them; comparing safety numbers tells the two apart.
-->
<script lang="ts">
  import type { UserRow } from '@dogpark/index';
  import Banner from '../../ui/Banner.svelte';
  import Button from '../../ui/Button.svelte';
  import { chatPath } from '../../paths.ts';

  interface Props {
    chatId: string;
    people: readonly UserRow[];
    /** The DID whose key is being accepted right now. */
    accepting?: string | null;
    error?: string | null;
    onaccept: (did: string) => void;
  }

  let { chatId, people, accepting = null, error = null, onaccept }: Props = $props();

  const names = $derived(people.map((p) => p.displayName));
  const title = $derived(
    names.length === 1
      ? `${names[0]}'s encryption key changed.`
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} have new encryption keys.`,
  );
  const they = $derived(people.length === 1 ? names[0] : 'they');
</script>

<div class="notice">
  <Banner tone="warning" icon="key" {title}>
    <p>Compare safety numbers before you accept {people.length === 1 ? 'it' : 'them'}. Until then, {they} may not be able to read new messages on a new device.</p>
    <details>
      <summary>What this means</summary>
      <p>
        Usually {people.length === 1 ? 'they' : 'each of them'} set up encrypted chat again, for example on a new device or after forgetting a passphrase.
        It could also mean someone else is standing in for {people.length === 1 ? 'them' : 'one of them'}. If the safety numbers match when you compare
        them in person or on a call, it's really {people.length === 1 ? 'them' : 'who it says'}. Until you accept, your messages here stay locked to the old
        key.
      </p>
    </details>
  </Banner>
  <ul class="people" role="list">
    {#each people as p (p.did)}
      <li>
        {#if people.length > 1}<span class="name">{p.displayName}</span>{/if}
        <Button size="sm" variant="secondary" icon="shield" href="{chatPath(chatId, 'safety')}?with={encodeURIComponent(p.did)}">Compare safety numbers</Button>
        <Button size="sm" variant="primary" icon="check" loading={accepting === p.did} disabled={accepting !== null && accepting !== p.did} onclick={() => onaccept(p.did)}>Accept new key</Button>
      </li>
    {/each}
  </ul>
  {#if error}<Banner tone="danger">{error}</Banner>{/if}
</div>

<style>
  .notice {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    padding: var(--space-sm) 0;
  }
  details {
    margin-top: var(--space-xs);
  }
  summary {
    cursor: pointer;
    font-weight: var(--weight-semibold);
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  summary:focus-visible {
    outline-offset: 2px;
  }
  details p {
    margin-top: var(--space-xs);
  }
  .people {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    margin: 0;
    padding: 0;
  }
  .people li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs);
  }
  .name {
    font-weight: var(--weight-semibold);
    margin-right: auto;
  }
</style>
