<!--
  A person's or group's picture, or their initials on a stable pastel accent when there is none.
  With `href` it is also a pointer shortcut to that page; it stays out of the tab order and away from
  screen readers, so the name beside it must carry the same link.
-->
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
    href?: string;
  }

  let { name, seed, src = '', size = 40, shape = 'circle', decorative = true, href }: Props = $props();
  let failed = $state(false);
  const accent = $derived(accentFor(seed));
</script>

{#snippet face()}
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
{/snippet}

{#if href}
  <a class="avatar-link" {href} tabindex="-1" aria-hidden="true">{@render face()}</a>
{:else}
  {@render face()}
{/if}

<style>
  .avatar-link {
    flex: none;
    display: inline-flex;
    border-radius: 50%;
    text-decoration: none;
  }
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
