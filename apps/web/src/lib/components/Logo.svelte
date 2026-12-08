<!-- The Dog Park mark (a ball resting on a rolling park hill, in a rounded tile) and optional wordmark. -->
<script lang="ts">
  interface Props {
    size?: number;
    wordmark?: boolean;
  }

  let { size = 36, wordmark = true }: Props = $props();
</script>

<span class="logo">
  <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
    <rect width="48" height="48" rx="14" class="tile" />
    <path d="M4 36c6-8 13-11 20-11s14 3 20 11v4a8 8 0 0 1-8 8H12a8 8 0 0 1-8-8z" class="hill" />
    <circle cx="31" cy="17" r="6.5" class="ball" />
    <path d="M25.6 14.2c2.2 1.1 3.6 3.3 3.6 5.9M36.4 19.8c-2.2-1.1-3.6-3.3-3.6-5.9" class="seam" />
  </svg>
  {#if wordmark}<span class="word">Dog Park</span>{/if}
</span>

<style>
  .logo {
    display: inline-flex;
    align-items: center;
    gap: var(--space-sm);
    color: var(--ink);
  }
  .tile {
    fill: var(--primary);
  }
  .hill {
    fill: var(--primary-strong);
  }
  .ball {
    fill: var(--accent-butter-fill);
    stroke: var(--accent-butter-ink);
    stroke-width: 1.5;
  }
  .seam {
    fill: none;
    stroke: var(--accent-butter-ink);
    stroke-width: 1.5;
    stroke-linecap: round;
  }
  .word {
    font-weight: 800;
    font-size: var(--text-xl);
    letter-spacing: -0.01em;
  }
</style>
