<!--
  Attachments of a post, comment or message: images in a grid (one large, or two to four tiles),
  other files as rows. Tapping opens the file.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import { formatBytes, type MediaRef } from '@dogpark/shared';
  import { mediaUrl, openMedia } from '../data/media.ts';
  import Icon from '../ui/Icon.svelte';
  let { media, onopen, ...rest }: { media: MediaRef[]; onopen?: (m: MediaRef) => void; [key: string]: unknown } = $props();
  const visual = $derived(media.filter((m) => m.kind === 'image' || m.kind === 'video'));
  const files = $derived(media.filter((m) => m.kind !== 'image' && m.kind !== 'video'));
  const shown = $derived(visual.slice(0, 4));
  const columns = $derived(shown.length === 1 ? '*' : '*, *');
  const rows = $derived(shown.length <= 2 ? 'auto' : 'auto, auto');
  function height(m: MediaRef): number {
    if (shown.length > 1) return 140;
    const ratio = m.width && m.height ? m.height / m.width : 0.75;
    return Math.round(Math.min(1.25, Math.max(0.5, ratio)) * 300);
  }
</script>

<stackLayout {...rest}>
  {#if shown.length}
    <gridLayout {columns} {rows} borderRadius={14}>
      {#each shown as m, i (m.id)}
        {@const url = mediaUrl(m.id, shown.length > 1 || m.kind === 'video')}
        <gridLayout
          row={shown.length <= 2 ? 0 : Math.floor(i / 2)}
          col={shown.length === 1 ? 0 : i % 2}
          height={height(m)}
          margin={1}
          class="surface-alt"
          accessible={true}
          accessibilityRole={AccessibilityRole.ImageButton}
          accessibilityLabel={m.alt || (m.kind === 'video' ? 'Video' : 'Photo')}
          ontap={() => (onopen ?? openMedia)(m)}
        >
          {#if url}
            <image src={url} stretch="aspectFill" loadMode="async" />
          {:else}
            <stackLayout verticalAlignment="middle" padding={12}>
              <Icon name={m.kind === 'video' ? 'play' : 'image'} size={32} class="faint" />
              {#if m.alt}<label text={m.alt} class="caption faint center" textWrap={true} maxLines={3} />{/if}
            </stackLayout>
          {/if}
          {#if m.kind === 'video'}<Icon name="play" size={40} class="ink" opacity={0.85} />{/if}
          {#if i === 3 && visual.length > 4}
            <label text={`+${visual.length - 4}`} class="h2 scrim center" verticalAlignment="middle" color="white" />
          {/if}
        </gridLayout>
      {/each}
    </gridLayout>
  {/if}
  {#each files as f (f.id)}
    <gridLayout columns="auto, *" class="well" marginTop={8} minHeight={48} accessible={true} accessibilityRole={AccessibilityRole.Button} accessibilityLabel={`File ${f.name ?? ''}, ${formatBytes(f.size)}`} ontap={() => (onopen ?? openMedia)(f)}>
      <Icon col={0} name={f.kind === 'audio' ? 'play' : 'file'} class="brand" />
      <stackLayout col={1} marginLeft={10} verticalAlignment="middle">
        <label text={f.name || 'Attachment'} class="ink w-semibold" />
        <label text={`${f.mime.split('/')[1]?.toUpperCase() ?? 'FILE'} · ${formatBytes(f.size)}`} class="caption soft" />
      </stackLayout>
    </gridLayout>
  {/each}
</stackLayout>
