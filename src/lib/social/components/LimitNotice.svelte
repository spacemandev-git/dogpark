<!--
  A community limit that stopped something new: what is full, that nothing is lost, and either a
  link to the community's settings (for those who run it) or who to ask. Shown where the thing
  was being made, instead of a bare error.
-->
<script lang="ts">
  import type { LimitNotice } from '../errors.ts';
  import Icon from '../icons/Icon.svelte';

  let { notice }: { notice: LimitNotice } = $props();
</script>

<div class="limit" role="alert">
  <Icon name="info" size={20} />
  <div class="text">
    <p class="title">{notice.title}</p>
    <p>{notice.body}</p>
    {#if notice.link}<p><a href={notice.link.href}>{notice.link.label}</a></p>{/if}
  </div>
</div>

<style>
  .limit {
    display: flex;
    gap: var(--space-md);
    align-items: flex-start;
    padding: var(--space-md) var(--space-lg);
    border-radius: var(--radius-lg);
    background: var(--warning-soft);
    color: var(--ink);
  }
  .limit :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--warning);
  }
  .text {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
  }
  .title {
    font-weight: var(--weight-bold);
  }
</style>
