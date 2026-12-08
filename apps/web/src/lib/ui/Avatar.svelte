<!-- A person's or group's picture, or their initials on a stable pastel accent when there is none. -->
<script lang="ts">
  import { accentFor } from '@dogpark/shared/theme';
  import { initials } from '../format.ts';

  interface Props {
    name: string;
    /** A DID or other stable key that picks the accent colour. */
    seed: string;
    src?: string;
    size?: number;
    shape?: 'circle' | 'rounded';
    /** Decorative when a name is shown right next to it. */
    decorative?: boolean;
  }

  let { name, seed, src = '', size = 40, shape = 'circle', decorative = true }: Props = $props();
  let failed = $state(false);
  const accent = $derived(accentFor(seed));
</script>

<span
  class={['avatar', shape]}
  style:--size="{size}px"
  style:background="var(--accent-{accent}-fill)"
  style:color="var(--accent-{accent}-ink)"
  role={decorative ? undefined : 'img'}
  aria-label={decorative ? undefined : name}
  aria-hidden={decorative ? 'true' : undefined}
>
  {#if src && !failed}
    <img {src} alt="" loading="lazy" onerror={() => (failed = true)} />
  {:else}
    <span class="initials">{initials(name)}</span>
  {/if}
</span>

<style>
  .avatar {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: var(--size);
    height: var(--size);
    overflow: hidden;
    font-weight: var(--weight-bold);
    font-size: calc(var(--size) * 0.38);
    line-height: 1;
    user-select: none;
  }
  .circle {
    border-radius: 50%;
  }
  .rounded {
    border-radius: calc(var(--size) * 0.28);
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
</style>
