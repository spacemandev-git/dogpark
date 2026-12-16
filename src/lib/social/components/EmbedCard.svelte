<!--
  A link preview, or a playable embed. The player is an iframe only when `safePlayer` approves its
  origin, it is sandboxed, and it loads only after the person presses play, so nothing contacts the
  provider until they choose to. Preview images go through the API's image proxy.
-->
<script lang="ts">
  import { isHttpUrl, type Embed } from '@dogpark/shared';
  import Icon from '../icons/Icon.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import { embedImageSrc, hostOf, safePlayer } from '../embed.ts';
  import { mediaHere } from '../media.ts';

  interface Props {
    embed: Embed;
    /** Shown in a composer: offers to remove the preview. */
    onremove?: () => void;
  }

  let { embed, onremove }: Props = $props();
  const player = $derived(safePlayer(embed));
  const media = mediaHere();
  const image = $derived(embedImageSrc(embed, media));
  let playing = $state(false);
</script>

<div class="embed">
  {#if player && playing}
    <div class="frame" style:aspect-ratio={player.aspect}>
      <iframe
        src={player.url}
        title={embed.title ?? `Player from ${hostOf(embed.url)}`}
        sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
        allow="encrypted-media; picture-in-picture; fullscreen"
        referrerpolicy="strict-origin-when-cross-origin"
        loading="lazy"
      ></iframe>
    </div>
  {:else if image}
    <div class="thumb">
      <img src={image} alt="" loading="lazy" />
      {#if player}
        <button type="button" class="play" onclick={() => (playing = true)} aria-label="Play {embed.title ?? 'media'} from {hostOf(embed.url)}">
          <Icon name="play" size={28} />
        </button>
      {/if}
    </div>
  {:else if player}
    <button type="button" class="play-bar" onclick={() => (playing = true)}>
      <Icon name="play" /> Play from {hostOf(embed.url)}
    </button>
  {/if}
  <!-- Another server may have made the card: anything but a web address is not a link. -->
  <a class="meta" href={isHttpUrl(embed.url) ? embed.url : undefined} target="_blank" rel="noopener noreferrer">
    <span class="site">{embed.siteName ?? hostOf(embed.url)}</span>
    {#if embed.title}<span class="title">{embed.title}</span>{/if}
    {#if embed.description}<span class="desc">{embed.description}</span>{/if}
  </a>
  {#if onremove}
    <div class="remove"><IconButton icon="close" label="Remove link preview" variant="secondary" size={36} onclick={onremove} /></div>
  {/if}
</div>

<style>
  .embed {
    position: relative;
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    overflow: hidden;
    background: var(--surface);
  }
  .frame {
    width: 100%;
    background: var(--surface-alt);
  }
  iframe {
    width: 100%;
    height: 100%;
    border: 0;
    display: block;
  }
  .thumb {
    position: relative;
    aspect-ratio: 1.91 / 1;
    background: var(--surface-alt);
  }
  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .play {
    position: absolute;
    inset: 0;
    margin: auto;
    width: 64px;
    height: 64px;
    border-radius: 50%;
    border: 0;
    display: grid;
    place-items: center;
    background: var(--primary-strong);
    color: var(--on-primary);
    cursor: pointer;
  }
  .play-bar {
    display: flex;
    gap: var(--space-sm);
    align-items: center;
    width: 100%;
    min-height: 48px;
    padding: 0 var(--space-lg);
    border: 0;
    background: var(--surface-alt);
    font-weight: var(--weight-bold);
    cursor: pointer;
  }
  .meta {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: var(--space-md) var(--space-lg);
    color: var(--ink);
    text-decoration: none;
  }
  .meta:hover .title {
    text-decoration: underline;
  }
  .meta:focus-visible {
    outline-offset: -3px;
  }
  .site {
    font-size: var(--text-xs);
    font-weight: var(--weight-bold);
    color: var(--ink-soft);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .title {
    font-weight: var(--weight-bold);
  }
  .desc {
    color: var(--ink-soft);
    font-size: var(--text-sm);
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
  }
  .remove {
    position: absolute;
    top: var(--space-sm);
    right: var(--space-sm);
  }
</style>
