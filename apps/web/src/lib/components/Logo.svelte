<!-- The Dog Park mark (the dog, drawn in scripts/dog.png and cut out by scripts/icons.ts) and optional wordmark. -->
<script lang="ts">
  import mark from '../assets/logo.webp';

  interface Props {
    size?: number;
    wordmark?: boolean;
  }

  let { size = 36, wordmark = true }: Props = $props();
</script>

<span class="logo">
  <img src={mark} width={size} height={size} alt="" draggable="false" />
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
  }
  .word {
    font-weight: 800;
    font-size: var(--text-xl);
    letter-spacing: -0.01em;
  }
</style>
