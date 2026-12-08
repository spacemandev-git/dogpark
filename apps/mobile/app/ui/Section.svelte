<!-- A titled block on a screen, with an optional action on the right ("See all"). -->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import type { Snippet } from 'svelte';
  let {
    title,
    action = '',
    onaction,
    inset = true,
    children,
    ...rest
  }: {
    title: string;
    action?: string;
    onaction?: () => void;
    /** False inside a container that already has side padding (forms). */
    inset?: boolean;
    children: Snippet;
    [key: string]: unknown;
  } = $props();
</script>

<stackLayout {...rest}>
  <gridLayout columns="*, auto" paddingLeft={inset ? 16 : 0} paddingRight={inset ? 8 : 0} minHeight={40}>
    <label col={0} text={title.toUpperCase()} class="overline soft" verticalAlignment="middle" accessibilityRole={AccessibilityRole.Header} accessibilityLabel={title} />
    {#if action}
      <button col={1} class="btn btn-sm btn-ghost" text={action} ontap={() => onaction?.()} accessibilityLabel={`${action}: ${title}`} />
    {/if}
  </gridLayout>
  {@render children()}
</stackLayout>
