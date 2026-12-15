<!--
  The Dog Park mark (the site's own app icon, `static/icons/icon-192.png`) and an optional plain
  wordmark. Set in the social screens' own type, not the site's display face.
-->
<script lang="ts">
  interface Props {
    size?: number;
    wordmark?: boolean;
  }

  let { size = 36, wordmark = true }: Props = $props();
</script>

<span class="logo">
  <img src="/icons/icon-192.png" width={size} height={size} alt="" draggable="false" />
  {#if wordmark}<span class="word">Dog Park</span>{/if}
</span>

<style>
  .logo {
    display: inline-flex;
    align-items: center;
    gap: var(--space-sm);
    color: var(--ink);
  }
  img {
    display: block;
    flex: none;
    object-fit: contain;
    border-radius: var(--radius-sm);
  }
  .word {
    font-weight: var(--weight-bold);
    font-size: var(--text-xl);
    white-space: nowrap;
  }
</style>
