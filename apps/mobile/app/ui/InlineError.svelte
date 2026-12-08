<!-- A short message inside a form or card: error, warning, success or info. -->
<script lang="ts">
  import { AccessibilityLiveRegion } from '@nativescript/core';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';
  let { text, kind = 'error', ...rest }: { text: string; kind?: 'error' | 'warn' | 'ok' | 'info'; [key: string]: unknown } = $props();
  const icon: IconName = $derived(kind === 'error' ? 'error' : kind === 'warn' ? 'warning' : kind === 'ok' ? 'checkCircle' : 'info');
</script>

<gridLayout rows="auto" columns="auto, *" class="alert alert-{kind}" accessible={true} accessibilityLabel={text} accessibilityLiveRegion={AccessibilityLiveRegion.Polite} {...rest}>
  <Icon col={0} name={icon} size={20} class="" />
  <label col={1} text={text} textWrap={true} marginLeft={8} verticalAlignment="middle" />
</gridLayout>
