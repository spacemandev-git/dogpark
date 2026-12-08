<!--
  A bottom sheet over the current screen, with a scrim that closes it. Place it in a Screen's
  `overlay`. Used for menus (`items`) and small forms (`children`).
-->
<script lang="ts">
  import { AccessibilityRole, type EventData, type View } from '@nativescript/core';
  import type { Snippet } from 'svelte';
  import { holdOverlay } from './overlay.ts';
  import { fade, fly } from '@nativescript-community/svelte-native/transitions';
  import ListRow from './ListRow.svelte';
  import type { MenuItem } from './types.ts';

  let {
    open,
    title = '',
    items = [],
    onclose,
    children,
  }: { open: boolean; title?: string; items?: MenuItem[]; onclose: () => void; children?: Snippet } = $props();

  let release = () => {};
</script>

{#if open}
  <gridLayout rows="*, auto" {@attach fade({ duration: 150 })}
    onloaded={(e: EventData) => { release(); release = holdOverlay(e.object as View); }} onunloaded={() => release()}>
    <stackLayout row={0} rowSpan={2} class="scrim" ontap={onclose} accessible={true} accessibilityLabel="Close" accessibilityRole={AccessibilityRole.Button} />
    <stackLayout row={1} class="sheet" paddingLeft={0} paddingRight={0} paddingBottom={24} {@attach fly({ y: 300, duration: 220 })}>
      <stackLayout class="grabber" width={40} height={4} borderRadius={2} horizontalAlignment="center" marginBottom={12} accessibilityHidden={true} />
      {#if title}<label text={title} class="h3 ink" paddingLeft={24} paddingRight={24} marginBottom={8} accessibilityRole={AccessibilityRole.Header} textWrap={true} />{/if}
      {#each items as item (item.label)}
        <ListRow title={item.label} icon={item.icon} danger={item.danger} class="row-quiet" ontap={() => { onclose(); item.ontap(); }} />
      {/each}
      {#if children}<stackLayout paddingLeft={24} paddingRight={24}>{@render children()}</stackLayout>{/if}
    </stackLayout>
  </gridLayout>
{/if}
