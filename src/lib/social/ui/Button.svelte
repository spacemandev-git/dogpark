<!-- The app's button. Renders a link when given `href`. Every size keeps a 44px touch target. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';
  import Spinner from './Spinner.svelte';

  interface Props extends Omit<HTMLButtonAttributes, 'children'> {
    variant?: 'primary' | 'secondary' | 'soft' | 'ghost' | 'danger';
    size?: 'md' | 'sm';
    href?: string;
    icon?: IconName;
    iconEnd?: IconName;
    loading?: boolean;
    full?: boolean;
    children?: Snippet;
  }

  let {
    variant = 'secondary',
    size = 'md',
    href,
    icon,
    iconEnd,
    loading = false,
    full = false,
    disabled = false,
    type = 'button',
    children,
    class: className = '',
    ...rest
  }: Props = $props();
</script>

{#snippet content()}
  {#if loading}
    <Spinner size={18} />
  {:else if icon}
    <Icon name={icon} size={size === 'sm' ? 18 : 20} />
  {/if}
  {#if children}<span class="label">{@render children()}</span>{/if}
  {#if iconEnd}<Icon name={iconEnd} size={18} />{/if}
{/snippet}

{#if href && !disabled}
  <a {href} class={['btn', variant, size, { full }, className]} aria-busy={loading || undefined}>
    {@render content()}
  </a>
{:else}
  <button
    {type}
    class={['btn', variant, size, { full }, className]}
    disabled={disabled || loading}
    aria-busy={loading || undefined}
    {...rest}
  >
    {@render content()}
  </button>
{/if}

<style>
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-sm);
    min-height: 44px;
    padding: 0 var(--space-lg);
    border-radius: var(--radius-pill);
    border: 1px solid transparent;
    font-weight: var(--weight-bold);
    font-size: var(--text-md);
    line-height: 1.2;
    text-decoration: none;
    cursor: pointer;
    white-space: nowrap;
    transition:
      background-color 120ms ease,
      border-color 120ms ease;
  }
  .btn.sm {
    padding: 0 var(--space-md);
    font-size: var(--text-sm);
  }
  .btn.full {
    width: 100%;
  }
  .label {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .primary {
    background: var(--primary-strong);
    color: var(--on-primary);
  }
  .primary:hover:not(:disabled) {
    background: color-mix(in srgb, var(--primary-strong) 88%, var(--ink));
  }
  .secondary {
    background: var(--surface);
    color: var(--ink);
    border-color: var(--control-line);
  }
  .secondary:hover:not(:disabled) {
    background: var(--surface-alt);
  }
  .soft {
    background: var(--primary);
    color: var(--primary-ink);
  }
  .soft:hover:not(:disabled) {
    background: color-mix(in srgb, var(--primary) 85%, var(--primary-ink));
  }
  .ghost {
    background: transparent;
    color: var(--ink);
  }
  .ghost:hover:not(:disabled) {
    background: var(--surface-alt);
  }
  .danger {
    background: var(--danger-soft);
    color: var(--ink);
    border-color: var(--danger);
  }
  .danger:hover:not(:disabled) {
    background: color-mix(in srgb, var(--danger-soft) 80%, var(--danger));
  }
  .btn:disabled {
    cursor: not-allowed;
    opacity: 0.55;
  }
  .btn:focus-visible {
    border-radius: var(--radius-pill);
  }
</style>
