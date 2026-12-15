<!-- A small busy indicator. Pair it with text or aria-busy; it is hidden from assistive tech. -->
<script lang="ts">
  let { size = 20 }: { size?: number } = $props();
</script>

<span class="spinner" style:--s="{size}px" aria-hidden="true"></span>

<style>
  .spinner {
    display: inline-block;
    width: var(--s);
    height: var(--s);
    border-radius: 50%;
    border: 2.5px solid currentColor;
    border-right-color: transparent;
    animation: spin 0.8s linear infinite;
    flex: none;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .spinner {
      animation: none;
      border-right-color: currentColor;
      opacity: 0.6;
    }
  }
</style>
