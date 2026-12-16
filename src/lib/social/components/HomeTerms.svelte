<!--
  Agreeing to the terms of the place a group lives, before anything is sent there: once before the
  first group from it is added, and again whenever its terms change.
-->
<script lang="ts">
  import type { FederationTerms } from '@dogpark/shared';
  import Button from '../ui/Button.svelte';
  import Checkbox from '../ui/Checkbox.svelte';

  interface Props {
    /** Its address, such as `oniondao.dev`. */
    home: string;
    homeName: string;
    terms: FederationTerms;
    /** Agreed before and changed since. */
    changed?: boolean;
    busy?: boolean;
    onagree: () => void;
    oncancel?: () => void;
  }

  let { home, homeName, terms, changed = false, busy = false, onagree, oncancel }: Props = $props();
  let agreed = $state(false);
  const name = $derived(homeName && homeName !== home ? `${homeName} (${home})` : home);
</script>

<div class="terms">
  <p>
    {#if changed}
      {name} changed its terms. Agree to them to keep using its groups here.
    {:else}
      These groups are on {name}. To read and post there through this app, agree to its rules first. {home} will get your name, handle and picture, and what you do in its groups.
    {/if}
  </p>
  <ul class="links" role="list">
    <li><a href={terms.url} target="_blank" rel="noopener noreferrer">Terms of {home}</a></li>
    <li><a href={terms.privacyUrl} target="_blank" rel="noopener noreferrer">Privacy notice of {home}</a></li>
  </ul>
  <Checkbox label="I agree to the terms and privacy notice of {home}" bind:checked={agreed} />
  <div class="actions">
    {#if oncancel}<Button variant="ghost" onclick={oncancel}>Cancel</Button>{/if}
    <Button variant="primary" loading={busy} disabled={!agreed} onclick={onagree}>Agree and continue</Button>
  </div>
</div>

<style>
  .terms {
    display: flex;
    flex-direction: column;
    gap: var(--space-md);
  }
  .links {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-lg);
    margin: 0;
  }
  .links a {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--space-sm);
  }
</style>
