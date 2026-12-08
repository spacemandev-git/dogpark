<!-- Buttons: primary, soft, quiet, ghost and danger. Shows a spinner and blocks taps while busy. -->
<script lang="ts">
  import { AccessibilityRole, AccessibilityState } from '@nativescript/core';
  let {
    text,
    variant = 'primary',
    size = 'md',
    busy = false,
    disabled = false,
    hint = '',
    class: cls = '',
    ontap,
    ...rest
  }: {
    text: string;
    variant?: 'primary' | 'soft' | 'quiet' | 'ghost' | 'danger';
    size?: 'md' | 'sm';
    busy?: boolean;
    disabled?: boolean;
    hint?: string;
    class?: string;
    ontap?: () => void;
    [key: string]: unknown;
  } = $props();
</script>

<!-- One auto row: a star row would fill all the leftover height in a stack that is not scrolled. -->
<gridLayout rows="auto" class={cls} {...rest}>
  <button
    class="btn btn-{variant} {size === 'sm' ? 'btn-sm' : ''}"
    text={busy ? '' : text}
    isEnabled={!disabled && !busy}
    accessibilityLabel={text}
    accessibilityHint={hint}
    accessibilityRole={AccessibilityRole.Button}
    accessibilityState={busy || disabled ? AccessibilityState.Disabled : undefined}
    ontap={() => !busy && !disabled && ontap?.()}
  />
  {#if busy}
    <activityIndicator busy={true} width={24} height={24} class={variant === 'primary' ? 'tint-ink' : 'brand'} accessibilityLabel="Working" />
  {/if}
</gridLayout>
