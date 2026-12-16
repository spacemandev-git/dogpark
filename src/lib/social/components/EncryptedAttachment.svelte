<!--
  A file from an encrypted chat. The bytes on the server are ciphertext, so nothing can point an
  <img> at them: the preview (an image's thumbnail) is decrypted on this device when shown, and the
  full file when the person opens it, into a blob URL that lives only in this tab.
-->
<script lang="ts">
  import { chatFileOpening } from '@dogpark/crypto';
  import { formatBytes, type EncryptedMediaRef } from '@dogpark/shared';
  import { onDestroy } from 'svelte';
  import { messageOf } from '../errors.ts';
  import Icon from '../icons/Icon.svelte';

  interface Props {
    file: EncryptedMediaRef;
    /** Downloads and decrypts the file, or its thumbnail. */
    open: (ref: EncryptedMediaRef, thumb: boolean) => Promise<Uint8Array>;
  }

  let { file, open }: Props = $props();
  let preview = $state<string | null>(null);
  let opening = $state(false);
  let error = $state<string | null>(null);
  const urls: string[] = [];

  const blobUrl = (bytes: Uint8Array, type: string) => {
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
    urls.push(url);
    return url;
  };

  $effect(() => {
    if (!file.thumb) return;
    let gone = false;
    open(file, true).then(
      (bytes) => {
        if (!gone) preview = blobUrl(bytes, 'image/jpeg');
      },
      () => {
        // Without a preview the file still shows as a named attachment.
      },
    );
    return () => {
      gone = true;
    };
  });

  onDestroy(() => urls.forEach((u) => URL.revokeObjectURL(u)));

  async function openFull() {
    if (opening) return;
    opening = true;
    error = null;
    // The type is the sender's word: only pictures and video open in a tab (on this app's origin),
    // and anything else is saved as bytes, never shown as a page.
    const how = chatFileOpening(file);
    // Opened now, before the download, so the browser treats it as a response to the click.
    const tab = how.tab ? window.open('', '_blank') : null;
    // Nothing in that tab can reach back to this one.
    if (tab) tab.opener = null;
    try {
      const url = blobUrl(await open(file, false), how.type);
      if (tab) tab.location.href = url;
      else {
        const a = document.createElement('a');
        a.href = url;
        a.download = file.name ?? 'attachment';
        a.click();
      }
    } catch (e) {
      tab?.close();
      error = messageOf(e, 'This file could not be opened. Try again.');
    } finally {
      opening = false;
    }
  }

  const label = $derived(`${file.name ?? (file.kind === 'image' ? 'Photo' : 'Attachment')} · ${formatBytes(file.size)}`);
</script>

<div class="att">
  {#if preview}
    <button type="button" class="thumb" onclick={openFull} aria-label="Open {label}">
      <img src={preview} alt={file.name ?? 'Photo'} width={file.thumb?.width} height={file.thumb?.height} />
    </button>
  {/if}
  <button type="button" class="file" onclick={openFull} aria-busy={opening}>
    <Icon name={file.kind === 'image' ? 'image' : file.kind === 'video' ? 'video' : 'file'} size={18} />
    <span>{opening ? 'Decrypting…' : label}</span>
  </button>
  {#if error}<p class="err" role="alert">{error}</p>{/if}
</div>

<style>
  .att {
    display: flex;
    flex-direction: column;
    gap: var(--space-xs);
    align-items: flex-start;
    margin-top: var(--space-xs);
  }
  .thumb {
    padding: 0;
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    overflow: hidden;
    background: var(--surface-alt);
    cursor: pointer;
    max-width: min(320px, 100%);
  }
  .thumb img {
    display: block;
    max-width: 100%;
    height: auto;
  }
  .file {
    display: inline-flex;
    align-items: center;
    gap: var(--space-xs);
    min-height: 44px;
    padding: var(--space-xs) var(--space-sm);
    border: 1px solid var(--control-line);
    border-radius: var(--radius-md);
    background: var(--surface);
    color: var(--ink);
    font: inherit;
    cursor: pointer;
    max-width: 100%;
    text-align: start;
  }
  .file span {
    overflow-wrap: anywhere;
  }
  .err {
    color: var(--danger);
    font-size: var(--text-sm);
    margin: 0;
  }
</style>
