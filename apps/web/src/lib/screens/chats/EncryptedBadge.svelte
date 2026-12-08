<!-- The "end-to-end encrypted" marker shown on every chat screen. -->
<script lang="ts">
  import Icon from '../../icons/Icon.svelte';

  let { href }: { href?: string } = $props();
</script>

{#if href}
  <a class="enc" {href}><Icon name="lock" size={14} /> End-to-end encrypted</a>
{:else}
  <span class="enc"><Icon name="lock" size={14} /> End-to-end encrypted</span>
{/if}

<style>
  .enc {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 10px;
    min-height: 24px;
    border-radius: var(--radius-pill);
    background: var(--success-soft);
    color: var(--ink);
    font-size: var(--text-xs);
    font-weight: var(--weight-bold);
    text-decoration: none;
    width: max-content;
  }
  a.enc:hover {
    text-decoration: underline;
  }
  .enc :global(svg) {
    color: var(--success);
  }
</style>
