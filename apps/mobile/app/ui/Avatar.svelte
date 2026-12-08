<!--
  A person's or group's picture, or their initials on a stable pastel accent (`accentFor`) when there
  is none. `src` is a media path or URL as the API gives it; `mediaSrc` adds the media token native image
  views need.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import { accentFor } from '@dogpark/shared/theme';
  import { initials } from '../lib/rows.ts';
  import { mediaSrc } from '../data/media.ts';
  let {
    name,
    id,
    src = '',
    size = 40,
    square = false,
    ...rest
  }: { name: string; id: string; src?: string; size?: number; square?: boolean; [key: string]: unknown } = $props();
  const radius = $derived(square ? Math.round(size / 4) : size / 2);
  const url = $derived(mediaSrc(src));
</script>

<gridLayout {...rest} width={size} height={size} borderRadius={radius} class="accent-{accentFor(id)}" accessible={true} accessibilityRole={AccessibilityRole.Image} accessibilityLabel={name}>
  {#if url}
    <image src={url} stretch="aspectFill" width={size} height={size} borderRadius={radius} loadMode="async" accessibilityHidden={true} />
  {:else}
    <label text={initials(name)} class="avatar" fontSize={Math.round(size * 0.38)} accessibilityHidden={true} />
  {/if}
</gridLayout>
