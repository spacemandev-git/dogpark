<!-- A failed load or action, said plainly, with a retry when there is one. -->
<script lang="ts">
  import Button from './Button.svelte';
  import Icon from '../icons/Icon.svelte';

  interface Props {
    message: string;
    onretry?: () => void;
  }

  let { message, onretry }: Props = $props();
</script>

<div class="inline-error" role="alert">
  <Icon name="alert" />
  <p>{message}</p>
  {#if onretry}<Button size="sm" icon="refresh" onclick={onretry}>Try again</Button>{/if}
</div>

<style>
  .inline-error {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-md);
    padding: var(--space-md) var(--space-lg);
    border-radius: var(--radius-md);
    border: 1px solid var(--danger);
    background: var(--danger-soft);
    color: var(--ink);
  }
  .inline-error > :global(svg) {
    color: var(--danger);
  }
  p {
    flex: 1 1 200px;
    font-weight: var(--weight-semibold);
  }
</style>
