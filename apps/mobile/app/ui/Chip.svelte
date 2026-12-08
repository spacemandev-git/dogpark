<!-- A selectable pill. Announced as a button with its selected state. -->
<script lang="ts">
  import { AccessibilityRole, AccessibilityState } from '@nativescript/core';
  import { glyph, type IconName } from './icons.ts';
  let { text, on = false, icon, ontap, a11y = '', ...rest }: {
    text: string;
    on?: boolean;
    icon?: IconName;
    ontap?: () => void;
    /** What a screen reader says instead of `text`, when the chip's text alone is ambiguous ("Off" among several rows). */
    a11y?: string;
    [key: string]: unknown;
  } = $props();
</script>

<label
  {...rest}
  class="chip {on ? 'on' : ''}"
  accessible={true}
  accessibilityRole={AccessibilityRole.Button}
  accessibilityLabel={a11y || text}
  accessibilityState={on ? AccessibilityState.Selected : undefined}
  minHeight={36}
  verticalAlignment="middle"
  ontap={() => ontap?.()}
>
  <formattedString>
    {#if icon}<span text={glyph(icon) + ' '} fontFamily="Material Icons Round, MaterialIconsRound-Regular" fontSize={15} />{/if}
    {#if on && !icon}<span text={glyph('check') + ' '} fontFamily="Material Icons Round, MaterialIconsRound-Regular" fontSize={15} />{/if}
    <span text={text} />
  </formattedString>
</label>
