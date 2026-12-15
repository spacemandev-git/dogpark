<!-- Placeholder shapes while content loads. Hidden from assistive tech; the container sets aria-busy. -->
<script lang="ts">
  interface Props {
    width?: string;
    height?: string;
    radius?: string;
    lines?: number;
    circle?: boolean;
  }

  let { width = '100%', height = '14px', radius = 'var(--radius-sm)', lines = 1, circle = false }: Props = $props();
</script>

{#if lines > 1}
  <span class="lines" aria-hidden="true">
    {#each { length: lines }, i (i)}
      <span class="sk" style:width={i === lines - 1 ? '60%' : width} style:height style:border-radius={radius}></span>
    {/each}
  </span>
{:else}
  <span class={["sk", circle && "circle"]} aria-hidden="true" style:width style:height={circle ? width : height} style:border-radius={circle ? '50%' : radius}></span>
{/if}

<style>
  .lines {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
    width: 100%;
    flex: 1 1 auto;
    min-width: 0;
  }
  .circle {
    flex: none;
  }
  /* Shapes shrink with their row so a 100%-wide line beside an avatar never overflows; circles keep their size. */
  .sk {
    display: block;
    flex: 0 1 auto;
    min-width: 0;
    background: var(--surface-alt);
    animation: pulse 1.4s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.55;
    }
  }
</style>
