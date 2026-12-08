<!-- A screen's title row: optional back link, title, subtitle and actions. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import IconButton from '../ui/IconButton.svelte';

  interface Props {
    title: string;
    subtitle?: string;
    back?: { href: string; label: string };
    actions?: Snippet;
    level?: 1 | 2;
  }

  let { title, subtitle, back, actions, level = 1 }: Props = $props();
</script>

<div class="page-header">
  {#if back}<IconButton icon="chevronLeft" label={back.label} href={back.href} variant="secondary" />{/if}
  <div class="titles">
    <svelte:element this={`h${level}`} class="title">{title}</svelte:element>
    {#if subtitle}<p class="subtitle">{subtitle}</p>{/if}
  </div>
  {#if actions}<div class="actions">{@render actions()}</div>{/if}
</div>

<style>
  .page-header {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-md);
    margin-bottom: var(--space-lg);
  }
  .titles {
    flex: 1 1 200px;
    min-width: 0;
  }
  .title {
    font-size: var(--text-xxl);
  }
  h2.title {
    font-size: var(--text-xl);
  }
  .subtitle {
    color: var(--ink-soft);
  }
  .actions {
    display: flex;
    gap: var(--space-sm);
    flex-wrap: wrap;
  }
</style>
