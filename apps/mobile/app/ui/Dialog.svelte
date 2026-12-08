<!--
  A centred dialog over the current screen, for decisions that need more than a native alert
  (entering a passphrase, picking a role). Destructive yes/no questions use `confirm()` in `dialogs.ts`.
-->
<script lang="ts">
  import { AccessibilityRole, type EventData, type View } from '@nativescript/core';
  import type { Snippet } from 'svelte';
  import { holdOverlay } from './overlay.ts';
  import { fade } from '@nativescript-community/svelte-native/transitions';
  let { open, title, body = '', onclose, children }: { open: boolean; title: string; body?: string; onclose: () => void; children?: Snippet } = $props();

  let release = () => {};
</script>

{#if open}
  <gridLayout {@attach fade({ duration: 150 })}
    onloaded={(e: EventData) => { release(); release = holdOverlay(e.object as View); }} onunloaded={() => release()}>
    <stackLayout class="scrim" ontap={onclose} accessible={true} accessibilityLabel="Close" accessibilityRole={AccessibilityRole.Button} />
    <stackLayout class="dialog" verticalAlignment="middle">
      <label text={title} class="h3 ink" textWrap={true} accessibilityRole={AccessibilityRole.Header} />
      {#if body}<label text={body} class="soft" textWrap={true} marginTop={8} />{/if}
      {#if children}<stackLayout marginTop={16}>{@render children()}</stackLayout>{/if}
    </stackLayout>
  </gridLayout>
{/if}
