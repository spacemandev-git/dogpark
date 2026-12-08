<!--
  One attachment in an encrypted chat bubble. A photo sent with a thumbnail shows that thumbnail,
  decrypted on the phone, in a box sized from the thumbnail's own width and height so the bubble
  does not jump when it arrives. Anything else, and a photo while its thumbnail loads or when it
  could not be fetched, is a tile with its name and size. Tapping opens the full file.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import { formatBytes, type EncryptedMediaRef } from '@dogpark/shared';
  import Icon from '../ui/Icon.svelte';

  let {
    ref,
    owner,
    sent,
    opening,
    thumbnail,
    onopen,
    ...rest
  }: {
    ref: EncryptedMediaRef;
    /** Whose it is, for screen readers: "Your" or "Maya’s". */
    owner: string;
    /** Only a sent message's files can be opened; one still sending has nothing on the server yet. */
    sent: boolean;
    opening: boolean;
    thumbnail: (ref: EncryptedMediaRef) => Promise<string | null>;
    onopen: () => void;
    [key: string]: unknown;
  } = $props();

  const MAX_W = 240;
  const MAX_H = 280;
  const MIN_SIDE = 96;

  let path = $state<string | null>(null);

  $effect(() => {
    const r = ref;
    path = null;
    if (r.kind !== 'image' || !r.thumb) return;
    let current = true;
    thumbnail(r)
      .then((p) => {
        if (current) path = p;
      })
      // The tile stays; tapping it still opens the photo.
      .catch(() => undefined);
    return () => {
      current = false;
    };
  });

  const box = $derived.by(() => {
    const t = ref.thumb;
    if (!t || !(t.width > 0 && t.height > 0)) return { width: MAX_W, height: Math.round(MAX_W * 0.75) };
    const scale = Math.min(MAX_W / t.width, MAX_H / t.height);
    return { width: Math.max(MIN_SIDE, Math.round(t.width * scale)), height: Math.max(MIN_SIDE, Math.round(t.height * scale)) };
  });

  const name = $derived(ref.name ?? (ref.kind === 'image' ? 'Photo' : 'File'));
  const label = $derived(ref.kind === 'image' ? `${owner} photo, ${name}` : `${owner} file, ${name}, ${formatBytes(ref.size)}`);
</script>

{#if path}
  <gridLayout width={box.width} height={box.height} borderRadius={12} class="surface-alt" marginTop={4} {...rest}
    ontap={() => sent && onopen()} accessible={true} accessibilityRole={AccessibilityRole.ImageButton} accessibilityLabel={label}
    accessibilityHint={sent ? 'Double tap to open the full photo' : 'Sending'}>
    <image src={path} stretch="aspectFill" loadMode="async" borderRadius={12} />
    {#if opening}<activityIndicator busy={true} width={32} height={32} />{/if}
  </gridLayout>
{:else}
  <gridLayout rows="auto" columns="auto, *" class="surface-alt" borderRadius={12} padding={8} marginTop={4} minWidth={180} {...rest}
    ontap={() => sent && onopen()} accessible={true} accessibilityRole={AccessibilityRole.Button} accessibilityLabel={label}
    accessibilityHint={sent ? 'Double tap to open' : 'Sending'}>
    {#if opening}
      <activityIndicator col={0} busy={true} width={24} height={24} />
    {:else}
      <Icon col={0} name={ref.kind === 'image' ? 'image' : 'file'} size={24} class="soft" />
    {/if}
    <stackLayout col={1} marginLeft={8}>
      <label text={name} class="caption ink" maxLines={1} />
      <label text={`${formatBytes(ref.size)}${sent ? ' · Tap to open' : ''}`} class="caption faint" />
    </stackLayout>
  </gridLayout>
{/if}
