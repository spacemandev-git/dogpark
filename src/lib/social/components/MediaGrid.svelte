<!-- Attachments of a post, comment or message: images in a grid, video and audio players, file downloads. -->
<script lang="ts">
  import { formatBytes, type MediaRef } from '@dogpark/shared';
  import { mediaHere } from '../media.ts';
  import Icon from '../icons/Icon.svelte';

  interface Props {
    media: readonly MediaRef[];
  }

  let { media }: Props = $props();
  // A group elsewhere serves its files from its home.
  const resolver = mediaHere();
  const mediaUrl = (id: string) => resolver.full(id);
  const mediaThumbUrl = (id: string) => resolver.thumb(id);
  const images = $derived(media.filter((m) => m.kind === 'image'));
  const players = $derived(media.filter((m) => m.kind === 'video' || m.kind === 'audio'));
  const files = $derived(media.filter((m) => m.kind === 'file'));
  // A picture the viewer may not read (or that was deleted) answers 404; show a quiet placeholder
  // instead of the browser's broken-image icon.
  let broken = $state<ReadonlySet<string>>(new Set());
</script>

{#if images.length}
  <div class="grid" data-count={Math.min(images.length, 4)}>
    {#each images.slice(0, 4) as image, i (image.id)}
      <a class="tile" href={mediaUrl(image.id)} target="_blank" rel="noopener noreferrer">
        {#if broken.has(image.id)}
          <span class="gone"><Icon name="image" size={24} />Photo not available</span>
        {:else}
          <img src={mediaThumbUrl(image.id)} alt={image.alt ?? `Photo ${i + 1} of ${images.length}`} loading="lazy" width={image.width} height={image.height} onerror={() => (broken = new Set([...broken, image.id]))} />
        {/if}
        {#if i === 3 && images.length > 4}<span class="more">+{images.length - 4}<span class="visually-hidden"> more photos</span></span>{/if}
      </a>
    {/each}
  </div>
{/if}

{#each players as m (m.id)}
  {#if m.kind === 'video'}
    <!-- svelte-ignore a11y_media_has_caption -->
    <video class="video" controls preload="metadata" src={mediaUrl(m.id)} poster={mediaThumbUrl(m.id)} aria-label={m.alt || m.name || 'Video'}></video>
  {:else}
    <audio class="audio" controls preload="metadata" src={mediaUrl(m.id)} aria-label={m.name || 'Audio'}></audio>
  {/if}
{/each}

{#if files.length}
  <ul class="files" role="list">
    {#each files as file (file.id)}
      <li>
        <a href={mediaUrl(file.id)} download={file.name ?? ''} class="file">
          <span class="file-icon"><Icon name="file" /></span>
          <span class="file-text">
            <span class="file-name">{file.name || 'Attachment'}</span>
            <span class="file-size">{formatBytes(file.size)}</span>
          </span>
          <Icon name="download" size={18} />
        </a>
      </li>
    {/each}
  </ul>
{/if}

<style>
  .grid {
    display: grid;
    gap: 4px;
    border-radius: var(--radius-md);
    overflow: hidden;
    grid-template-columns: 1fr 1fr;
  }
  .grid[data-count='1'] {
    grid-template-columns: 1fr;
  }
  .grid[data-count='3'] .tile:first-child {
    grid-row: span 2;
  }
  .gone {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-xs);
    width: 100%;
    height: 100%;
    min-height: 120px;
    color: var(--ink-muted);
    font-size: var(--text-sm);
  }
  .tile {
    position: relative;
    display: block;
    background: var(--surface-alt);
    aspect-ratio: 4 / 3;
  }
  .grid[data-count='1'] .tile {
    aspect-ratio: auto;
    max-height: 520px;
  }
  .grid[data-count='3'] .tile:first-child {
    aspect-ratio: auto;
  }
  .tile img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .grid[data-count='1'] .tile img {
    height: auto;
    max-height: 520px;
  }
  .tile:focus-visible {
    outline-offset: -3px;
  }
  .more {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: var(--overlay);
    color: white;
    font-size: var(--text-xl);
    font-weight: var(--weight-bold);
  }
  .video {
    width: 100%;
    max-height: 520px;
    border-radius: var(--radius-md);
    background: var(--surface-alt);
  }
  .audio {
    width: 100%;
  }
  .files {
    display: flex;
    flex-direction: column;
    gap: var(--space-sm);
  }
  .file {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    min-height: 56px;
    padding: var(--space-sm) var(--space-md);
    border-radius: var(--radius-md);
    background: var(--surface-alt);
    color: var(--ink);
    text-decoration: none;
  }
  .file:hover {
    background: color-mix(in srgb, var(--surface-alt) 80%, var(--line));
  }
  .file-icon {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: var(--radius-sm);
    background: var(--accent-sky-fill);
    color: var(--accent-sky-ink);
  }
  .file-text {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .file-name {
    font-weight: var(--weight-semibold);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .file-size {
    font-size: var(--text-sm);
    color: var(--ink-soft);
  }
</style>
