<!-- A flat surface with a 1px line. `tone="quiet"` uses the alternate fill for wells. -->
<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    as?: 'section' | 'article' | 'div' | 'li' | 'aside';
    tone?: 'surface' | 'quiet' | 'brand';
    padding?: 'none' | 'sm' | 'md' | 'lg';
    label?: string;
    class?: string;
    children: Snippet;
  }

  let { as = 'section', tone = 'surface', padding = 'md', label, class: className = '', children }: Props = $props();
</script>

<svelte:element this={as} class={['card', tone, `pad-${padding}`, className]} aria-label={label}>
  {@render children()}
</svelte:element>

<style>
  .card {
    border-radius: var(--radius-lg);
    border: 1px solid var(--line);
    min-width: 0;
  }
  .surface {
    background: var(--surface);
  }
  .quiet {
    background: var(--surface-alt);
    border-color: transparent;
  }
  .brand {
    background: var(--primary);
    color: var(--primary-ink);
    border-color: transparent;
  }
  .pad-none {
    padding: 0;
  }
  .pad-sm {
    padding: var(--space-md);
  }
  .pad-md {
    padding: var(--space-lg);
  }
  .pad-lg {
    padding: var(--space-xl);
  }
</style>
