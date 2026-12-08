<!-- An inline notice: info, success, warning or danger, with an optional action. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';
  import type { Tone } from './types.ts';

  interface Props {
    tone?: Tone;
    title?: string;
    icon?: IconName;
    children?: Snippet;
    action?: Snippet;
  }

  let { tone = 'info', title, icon, children, action }: Props = $props();
  const DEFAULT_ICON: Record<Tone, IconName> = { info: 'info', success: 'checkCircle', warning: 'alert', danger: 'xCircle' };
</script>

<div class={['banner', tone]} role={tone === 'danger' ? 'alert' : undefined}>
  <span class="icon"><Icon name={icon ?? DEFAULT_ICON[tone]} /></span>
  <div class="text">
    {#if title}<p class="title">{title}</p>{/if}
    {#if children}<div class="body">{@render children()}</div>{/if}
  </div>
  {#if action}<div class="action">{@render action()}</div>{/if}
</div>

<style>
  .banner {
    display: flex;
    gap: var(--space-md);
    align-items: flex-start;
    padding: var(--space-md) var(--space-lg);
    border-radius: var(--radius-md);
    flex-wrap: wrap;
  }
  .info {
    background: var(--accent-sky-fill);
    color: var(--accent-sky-ink);
  }
  .success {
    background: var(--success-soft);
    --icon: var(--success);
  }
  .warning {
    background: var(--warning-soft);
    --icon: var(--warning);
  }
  .danger {
    background: var(--danger-soft);
    --icon: var(--danger);
  }
  .icon {
    color: var(--icon, currentColor);
    display: grid;
    padding-top: 2px;
  }
  .text {
    flex: 1 1 200px;
    min-width: 0;
  }
  .title {
    font-weight: var(--weight-bold);
  }
  .action {
    align-self: center;
  }
</style>
