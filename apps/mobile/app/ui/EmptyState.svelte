<!-- What a screen shows when there is nothing yet, with the next useful step. -->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';
  let { icon, title, body = '', children, ...rest }: { icon: IconName; title: string; body?: string; children?: Snippet; [key: string]: unknown } = $props();
</script>

<stackLayout {...rest} padding={32} verticalAlignment="middle">
  <gridLayout width={72} height={72} borderRadius={36} class="tint" horizontalAlignment="center">
    <Icon name={icon} size={34} class="tint-ink" />
  </gridLayout>
  <label text={title} class="h3 ink center" textWrap={true} marginTop={16} accessibilityRole={AccessibilityRole.Header} />
  {#if body}<label text={body} class="soft center" textWrap={true} marginTop={6} />{/if}
  {#if children}<stackLayout marginTop={20} horizontalAlignment="center">{@render children()}</stackLayout>{/if}
</stackLayout>
