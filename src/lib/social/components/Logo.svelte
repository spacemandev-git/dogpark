<!--
  The community's mark: the host's own app icon (`/icons/192.png`, the community's picture or its
  initials) and, optionally, its name. Set in the app's own type.
-->
<script lang="ts">
  import { communityName, currentCommunity } from '../community.svelte.ts';
  import { iconUrl } from '../site.ts';

  interface Props {
    size?: number;
    wordmark?: boolean;
  }

  let { size = 36, wordmark = true }: Props = $props();
  const src = $derived(iconUrl(currentCommunity()?.iconTag ?? '0'));
</script>

<span class="logo">
  <img {src} width={size} height={size} alt="" draggable="false" />
  {#if wordmark}<span class="word">{communityName()}</span>{/if}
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
    border-radius: var(--radius-md);
  }
  .word {
    font-weight: var(--weight-bold);
    font-size: var(--text-xl);
    white-space: nowrap;
  }
</style>
