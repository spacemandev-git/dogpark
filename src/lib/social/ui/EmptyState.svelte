<!-- What a list shows when it has nothing in it yet: an icon, a sentence of why, and what to do next. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';

  interface Props {
    icon: IconName;
    title: string;
    body?: string;
    compact?: boolean;
    action?: Snippet;
  }

  let { icon, title, body, compact = false, action }: Props = $props();
</script>

<div class={['empty', { compact }]}>
  <span class="badge"><Icon name={icon} size={compact ? 22 : 28} /></span>
  <h3>{title}</h3>
  {#if body}<p>{body}</p>{/if}
  {#if action}<div class="action">{@render action()}</div>{/if}
</div>

<style>
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: var(--space-sm);
    padding: var(--space-xxxl) var(--space-xl);
    border-radius: var(--radius-lg);
    background: var(--surface-alt);
  }
  .compact {
    padding: var(--space-xl) var(--space-lg);
  }
  .badge {
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    border-radius: 50%;
    background: var(--primary);
    color: var(--primary-ink);
    margin-bottom: var(--space-xs);
  }
  .compact .badge {
    width: 44px;
    height: 44px;
  }
  h3 {
    font-size: var(--text-lg);
  }
  p {
    color: var(--ink-soft);
    max-width: 44ch;
  }
  .action {
    margin-top: var(--space-sm);
  }
</style>
