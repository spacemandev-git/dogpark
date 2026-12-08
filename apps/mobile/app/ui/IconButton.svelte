<!-- A 48dp icon-only button. The label is required: it is what screen readers announce. -->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  import { glyph, type IconName } from './icons.ts';
  let {
    name,
    label,
    on = false,
    disabled = false,
    badge = 0,
    class: cls = '',
    ontap,
    ...rest
  }: { name: IconName; label: string; on?: boolean; disabled?: boolean; badge?: number; class?: string; ontap?: () => void; [key: string]: unknown } = $props();
</script>

<gridLayout width={48} height={48} class={cls} {...rest}>
  <button
    class="icon-btn {on ? 'on' : ''}"
    text={glyph(name)}
    isEnabled={!disabled}
    opacity={disabled ? 0.4 : 1}
    accessibilityLabel={label}
    accessibilityRole={AccessibilityRole.Button}
    ontap={() => ontap?.()}
  />
  {#if badge > 0}
    <label class="badge" text={badge > 99 ? '99+' : String(badge)} horizontalAlignment="right" verticalAlignment="top" marginTop={4} marginRight={2} accessibilityHidden={true} />
  {/if}
</gridLayout>
