<!--
  The top bar of every screen: a back or close button, a title, and up to three actions. Flat: the
  page colour with no line, so it reads as part of the page. `large` is for the root of each tab.
-->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { Snippet } from 'svelte';
  import IconButton from './IconButton.svelte';
  import type { HeaderAction } from './types.ts';

  let {
    title,
    subtitle = '',
    large = false,
    lead = 'none',
    onlead,
    actions = [],
    titleTap,
    extra,
    ...rest
  }: {
    title: string;
    subtitle?: string;
    large?: boolean;
    lead?: 'back' | 'close' | 'none';
    onlead?: () => void;
    actions?: HeaderAction[];
    titleTap?: () => void;
    extra?: Snippet;
    [key: string]: unknown;
  } = $props();
</script>

<!--
  `extra` (a search bar, usually) gets its own row under the title.
  The outer grid's colour runs up under the status bar on iOS. Its contents must not follow it:
  NativeScript stretched each nested layout up there too while shifting the buttons back down, so
  in a modal the Close button hung outside its parent and only its top edge took taps.
-->
<gridLayout {...rest} columns="auto, *, auto" rows="auto, auto" class="bg">
  <gridLayout row={0} colSpan={3} columns="auto, *, auto" paddingLeft={lead === 'none' ? 16 : 4} paddingRight={4} minHeight={56} iosOverflowSafeAreaEnabled={false}>
  {#if lead !== 'none'}
    <contentView col={0}>
      <IconButton name={lead === 'back' ? 'back' : 'close'} label={lead === 'back' ? 'Back' : 'Close'} ontap={() => onlead?.()} />
    </contentView>
  {/if}
  <stackLayout col={1} verticalAlignment="middle" paddingLeft={lead === 'none' ? 0 : 4} accessible={true} accessibilityRole={AccessibilityRole.Header} accessibilityLabel={subtitle ? `${title}, ${subtitle}` : title} ontap={() => titleTap?.()}>
    <label text={title} class={large ? 'h1 ink' : 'h3 ink'} textWrap={false} />
    {#if subtitle}<label text={subtitle} class="caption soft" />{/if}
  </stackLayout>
  <stackLayout col={2} orientation="horizontal" verticalAlignment="middle">
    {#each actions as action (action.label)}
      <IconButton name={action.icon} label={action.label} badge={action.badge ?? 0} ontap={action.ontap} />
    {/each}
  </stackLayout>
  </gridLayout>
  {#if extra}<stackLayout row={1} colSpan={3}>{@render extra()}</stackLayout>{/if}
</gridLayout>
