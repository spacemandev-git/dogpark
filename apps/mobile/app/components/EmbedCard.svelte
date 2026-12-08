<!--
  A link preview. Playable embeds (allow-listed players) show a play affordance and open in the
  system browser: the app never puts third-party players in a web view.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { Embed } from '@dogpark/shared';
  import { embedImageUrl } from '../data/media.ts';
  import Icon from '../ui/Icon.svelte';
  import IconButton from '../ui/IconButton.svelte';
  let { embed, onopen, onremove, ...rest }: { embed: Embed; onopen?: (url: string) => void; onremove?: () => void; [key: string]: unknown } = $props();
  const host = $derived(embed.siteName || (() => { try { return new URL(embed.url).host; } catch { return embed.url; } })());
  const image = $derived(embed.image ? embedImageUrl(embed.image) : '');
  const playable = $derived(!!embed.player || embed.kind === 'video' || embed.kind === 'audio');
</script>

<gridLayout {...rest} rows="auto, auto" class="card" padding={0} accessible={true} accessibilityRole={AccessibilityRole.Link} accessibilityLabel={`${playable ? 'Play' : 'Link'}: ${embed.title ?? host}`} ontap={() => onopen?.(embed.url)}>
  {#if image || playable}
    <gridLayout row={0} height={150} class="surface-alt" borderTopLeftRadius={20} borderTopRightRadius={20}>
      {#if image}<image src={image} stretch="aspectFill" />{/if}
      {#if playable}
        <gridLayout width={56} height={56} borderRadius={28} class="btn-primary">
          <Icon name="play" size={34} />
        </gridLayout>
      {/if}
    </gridLayout>
  {/if}
  <gridLayout rows="auto" row={1} columns="*, auto" padding={12}>
    <stackLayout col={0}>
      <label text={host} class="caption faint" />
      {#if embed.title}<label text={embed.title} class="ink w-semibold" textWrap={true} maxLines={2} />{/if}
      {#if embed.description}<label text={embed.description} class="caption soft" textWrap={true} maxLines={2} />{/if}
    </stackLayout>
    {#if onremove}
      <IconButton col={1} name="close" label="Remove link preview" ontap={onremove} />
    {:else}
      <Icon col={1} name="openInNew" size={18} class="faint" verticalAlignment="top" />
    {/if}
  </gridLayout>
</gridLayout>
