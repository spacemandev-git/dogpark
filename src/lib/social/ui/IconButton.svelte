<!-- A square icon-only button with a required accessible label and an optional count badge. -->
<script lang="ts">
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';

  interface Props extends Omit<HTMLButtonAttributes, 'children'> {
    icon: IconName;
    label: string;
    href?: string;
    variant?: 'ghost' | 'soft' | 'secondary' | 'primary';
    size?: number;
    badge?: number;
  }

  let { icon, label, href, variant = 'ghost', size = 44, badge = 0, type = 'button', class: className = '', ...rest }: Props = $props();
</script>

{#snippet inner()}
  <Icon name={icon} size={Math.round(size * 0.48)} />
  {#if badge > 0}
    <span class="badge" aria-hidden="true">{badge > 99 ? '99+' : badge}</span>
  {/if}
{/snippet}

{#if href}
  <a {href} class={['icon-btn', variant, className]} style:--size="{size}px" aria-label={badge ? `${label}, ${badge} unread` : label} title={label}>
    {@render inner()}
  </a>
{:else}
  <button {type} class={['icon-btn', variant, className]} style:--size="{size}px" aria-label={badge ? `${label}, ${badge} unread` : label} title={label} {...rest}>
    {@render inner()}
  </button>
{/if}

<style>
  .icon-btn {
    position: relative;
    display: inline-grid;
    place-items: center;
    flex: none;
    width: max(var(--size), 44px);
    height: max(var(--size), 44px);
    border-radius: var(--radius-pill);
    border: 1px solid transparent;
    background: transparent;
    color: var(--ink-soft);
    cursor: pointer;
    text-decoration: none;
  }
  .icon-btn:hover:not(:disabled) {
    background: var(--surface-alt);
    color: var(--ink);
  }
  .soft {
    background: var(--primary);
    color: var(--primary-ink);
  }
  .secondary {
    background: var(--surface);
    border-color: var(--control-line);
    color: var(--ink);
  }
  .primary {
    background: var(--primary-strong);
    color: var(--on-primary);
  }
  .primary:hover:not(:disabled) {
    background: color-mix(in srgb, var(--primary-strong) 88%, var(--ink));
    color: var(--on-primary);
  }
  .icon-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .icon-btn:focus-visible {
    border-radius: var(--radius-pill);
  }
  .badge {
    position: absolute;
    top: 4px;
    right: 2px;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: var(--radius-pill);
    background: var(--danger);
    color: var(--surface);
    font-size: 11px;
    font-weight: var(--weight-bold);
    line-height: 18px;
    text-align: center;
  }
</style>
