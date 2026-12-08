<!--
  A tappable row: leading content (avatar or icon), title, subtitle, and trailing content
  (meta text, a chevron, a badge). At least 56dp tall.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';
  let {
    title,
    subtitle = '',
    meta = '',
    icon,
    danger = false,
    chevron = false,
    badge = 0,
    lines = 1,
    leading,
    trailing,
    ontap,
    a11y = '',
    ...rest
  }: {
    title: string;
    subtitle?: string;
    meta?: string;
    icon?: IconName;
    danger?: boolean;
    chevron?: boolean;
    badge?: number;
    lines?: number;
    leading?: Snippet;
    trailing?: Snippet;
    ontap?: () => void;
    a11y?: string;
    [key: string]: unknown;
  } = $props();
</script>

<gridLayout rows="auto"
  {...rest}
  columns="auto, *, auto"
  class="row"
  accessible={!!ontap}
  accessibilityRole={ontap ? AccessibilityRole.Button : undefined}
  accessibilityLabel={a11y || [title, subtitle, meta, badge ? `${badge} unread` : ''].filter(Boolean).join(', ')}
  ontap={() => ontap?.()}
>
  <stackLayout col={0} verticalAlignment="middle" marginRight={leading || icon ? 12 : 0}>
    {#if leading}{@render leading()}{:else if icon}<Icon name={icon} class={danger ? 'danger' : 'soft'} />{/if}
  </stackLayout>
  <stackLayout col={1} verticalAlignment="middle">
    <label text={title} class="w-semibold {danger ? 'danger' : 'ink'}" textWrap={lines > 1} maxLines={lines} />
    {#if subtitle}<label text={subtitle} class="caption soft" textWrap={true} maxLines={lines > 1 ? lines : 2} marginTop={2} />{/if}
  </stackLayout>
  <stackLayout col={2} orientation="horizontal" verticalAlignment="middle" marginLeft={8}>
    {#if meta}<label text={meta} class="caption faint" verticalAlignment="middle" />{/if}
    {#if badge > 0}<label class="badge" text={badge > 99 ? '99+' : String(badge)} marginLeft={6} verticalAlignment="middle" />{/if}
    {@render trailing?.()}
    {#if chevron}<Icon name="chevronRight" class="faint" />{/if}
  </stackLayout>
</gridLayout>
