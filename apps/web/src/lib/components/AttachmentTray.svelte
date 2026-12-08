<!-- Files attached in a composer, each with its upload progress, a compression note, or why it failed. -->
<script lang="ts">
  import { LIMITS, formatBytes } from '@dogpark/shared';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/paths.ts';
  import IconButton from '../ui/IconButton.svelte';
  import ProgressBar from '../ui/ProgressBar.svelte';
  import type { Upload } from '../types.ts';

  interface Props {
    uploads: readonly Upload[];
    onremove?: (localId: string) => void;
  }

  let { uploads, onremove }: Props = $props();
  const KIND_ICON: Record<Upload['kind'], IconName> = { image: 'image', video: 'video', audio: 'audio', file: 'file' };
</script>

{#if uploads.length}
  <ul class="tray" role="list" aria-label="Attachments">
    {#each uploads as upload (upload.localId)}
      <li class={['item', upload.status]}>
        <span class="preview">
          {#if upload.previewUrl && upload.kind === 'image'}
            <img src={upload.previewUrl} alt="" />
          {:else}
            <Icon name={KIND_ICON[upload.kind]} size={22} />
          {/if}
        </span>
        <span class="text">
          <span class="name">{upload.name}</span>
          <span class="status">
            {#if upload.status === 'uploading'}
              Uploading · {Math.round(upload.progress * 100)}% of {formatBytes(upload.size)}
            {:else if upload.status === 'compressing'}
              {formatBytes(upload.size)} is over {formatBytes(LIMITS.attachmentMaxBytes)}, so it is being compressed. This can take a minute.
            {:else if upload.status === 'failed'}
              <span class="error">{upload.error ?? 'This file could not be uploaded.'}</span>
            {:else}
              {formatBytes(upload.size)}
            {/if}
          </span>
          {#if upload.status === 'uploading'}
            <ProgressBar value={upload.progress} label="Uploading {upload.name}" />
          {:else if upload.status === 'compressing'}
            <span class="indeterminate" aria-hidden="true"></span>
          {/if}
        </span>
        {#if onremove}
          <IconButton icon="close" label="Remove {upload.name}" size={40} onclick={() => onremove(upload.localId)} />
        {/if}
      </li>
    {/each}
  </ul>
{/if}

<style>
  .tray {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr));
    gap: var(--space-sm);
  }
  .item {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-sm);
    border-radius: var(--radius-md);
    background: var(--surface-alt);
    min-width: 0;
  }
  .item.failed {
    background: var(--danger-soft);
  }
  .preview {
    flex: none;
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    border-radius: var(--radius-sm);
    background: var(--surface);
    color: var(--ink-soft);
    overflow: hidden;
  }
  .preview img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .name {
    font-weight: var(--weight-semibold);
    font-size: var(--text-sm);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .status {
    font-size: var(--text-xs);
    color: var(--ink-soft);
  }
  .error {
    color: var(--ink);
    font-weight: var(--weight-semibold);
  }
  .indeterminate {
    height: 6px;
    border-radius: var(--radius-pill);
    background: var(--surface);
    position: relative;
    overflow: hidden;
  }
  .indeterminate::after {
    content: '';
    position: absolute;
    inset: 0;
    width: 40%;
    border-radius: inherit;
    background: var(--warning);
    animation: slide 1.3s ease-in-out infinite;
  }
  @keyframes slide {
    from {
      translate: -100% 0;
    }
    to {
      translate: 250% 0;
    }
  }
</style>
