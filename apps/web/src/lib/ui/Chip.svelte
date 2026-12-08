<!-- A toggleable filter chip (aria-pressed). -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';

  interface Props {
    selected?: boolean;
    icon?: IconName;
    onclick?: () => void;
    children: Snippet;
  }

  let { selected = false, icon, onclick, children }: Props = $props();
</script>

<button type="button" class={['chip', { selected }]} aria-pressed={selected} {onclick}>
  {#if selected}<Icon name="check" size={16} />{:else if icon}<Icon name={icon} size={16} />{/if}
  {@render children()}
</button>

<style>
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 var(--space-lg);
    border-radius: var(--radius-pill);
    border: 1px solid var(--control-line);
    background: var(--surface);
    font-weight: var(--weight-semibold);
    font-size: var(--text-sm);
    cursor: pointer;
  }
  .chip:hover {
    background: var(--surface-alt);
  }
  .chip.selected {
    background: var(--primary);
    color: var(--primary-ink);
    border-color: var(--primary);
  }
  .chip:focus-visible {
    border-radius: var(--radius-pill);
  }
</style>
