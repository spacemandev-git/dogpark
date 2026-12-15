<!-- A small static label: a pastel accent, or a status tone. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { FlairColor } from '@dogpark/shared';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';

  interface Props {
    accent?: FlairColor;
    tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'brand';
    icon?: IconName;
    children: Snippet;
  }

  let { accent, tone = 'neutral', icon, children }: Props = $props();
</script>

<span
  class={['tag', !accent && tone]}
  style:background={accent ? `var(--accent-${accent}-fill)` : undefined}
  style:color={accent ? `var(--accent-${accent}-ink)` : undefined}
>
  {#if icon}<Icon name={icon} size={14} />{/if}
  {@render children()}
</span>

<style>
  .tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 10px;
    border-radius: var(--radius-pill);
    font-size: var(--text-xs);
    font-weight: var(--weight-bold);
    line-height: 1.6;
    white-space: nowrap;
    vertical-align: middle;
  }
  .neutral {
    background: var(--surface-alt);
    color: var(--ink-soft);
  }
  .brand {
    background: var(--primary);
    color: var(--primary-ink);
  }
  .success {
    background: var(--success-soft);
    color: var(--ink);
  }
  .warning {
    background: var(--warning-soft);
    color: var(--ink);
  }
  .danger {
    background: var(--danger-soft);
    color: var(--ink);
  }
</style>
