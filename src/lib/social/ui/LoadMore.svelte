<!-- "Load more" at the end of a paged list (views take a larger limit to page back). -->
<script lang="ts">
  import Button from './Button.svelte';

  interface Props {
    hasMore: boolean;
    loading?: boolean;
    label?: string;
    onclick: () => void;
  }

  let { hasMore, loading = false, label = 'Load more', onclick }: Props = $props();
</script>

{#if hasMore || loading}
  <div class="load-more">
    <Button variant="secondary" {loading} {onclick}>{loading ? 'Loading…' : label}</Button>
  </div>
{/if}

<style>
  .load-more {
    display: flex;
    justify-content: center;
    padding: var(--space-md) 0;
  }
</style>
