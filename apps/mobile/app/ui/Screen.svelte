<!--
  A full screen: page, header, content, an optional overlay (sheet or dialog) and the toast host.
  Every screen in the app is built on this so safe areas, the iOS keyboard, status bar style and
  toasts are handled once.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { EventData, Page } from '@nativescript/core';
  import Header from './Header.svelte';
  import ToastHost from './ToastHost.svelte';
  import { themeMode } from '../theme/mode.ts';
  import { back } from '../nav/nav.ts';
  import { avoidKeyboard } from '../lib/native/keyboard.ts';
  import type { HeaderAction } from './types.ts';

  let {
    title,
    subtitle = '',
    large = false,
    lead = 'back',
    onlead,
    actions = [],
    headerExtra,
    children,
    overlay,
    footer,
    onappear,
  }: {
    title: string;
    subtitle?: string;
    large?: boolean;
    lead?: 'back' | 'close' | 'none';
    onlead?: () => void;
    actions?: HeaderAction[];
    headerExtra?: Snippet;
    children: Snippet;
    overlay?: Snippet;
    footer?: Snippet;
    onappear?: () => void;
  } = $props();

  let stopAvoiding = () => {};
  /** What the iOS keyboard covers of this screen, in points. */
  let keyboardCovers = $state(0);

  function loaded(e: EventData) {
    stopAvoiding();
    stopAvoiding = avoidKeyboard(e.object as Page, (covered) => (keyboardCovers = covered));
  }
</script>

<page actionBarHidden={true} class="page" statusBarStyle={$themeMode === 'dark' ? 'light' : 'dark'} onnavigatedTo={() => onappear?.()}
  onloaded={loaded} onunloaded={() => stopAvoiding()}>
  <!-- Not clipped: an open dialog's overlay reaches up past this grid's top, under the status bar. -->
  <gridLayout rows="auto, *, auto" marginBottom={keyboardCovers} clipToBounds={false}>
    <Header row={0} {title} {subtitle} {large} {lead} onlead={onlead ?? back} {actions} extra={headerExtra} />
    <gridLayout row={1}>
      {@render children()}
    </gridLayout>
    {#if footer}
      <stackLayout row={2}>{@render footer()}</stackLayout>
    {/if}
    {#if overlay}
      <!-- An open Dialog or Sheet makes this modal and pulls it up under the status bar (ui/overlay.ts). -->
      <gridLayout row={0} rowSpan={3} class="screen-overlay" isPassThroughParentEnabled={true}>{@render overlay()}</gridLayout>
    {/if}
    <ToastHost row={1} rowSpan={2} />
  </gridLayout>
</page>
