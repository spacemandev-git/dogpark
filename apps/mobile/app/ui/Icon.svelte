<!-- A glyph from the icon font. Decorative unless given a label. -->
<script lang="ts">
  import { glyph, type IconName } from './icons.ts';
  let { name, size = 24, class: cls = '', label = '', ...rest }: { name: IconName; size?: number; class?: string; label?: string; [key: string]: unknown } = $props();
</script>

<label
  {...rest}
  class="icon {cls}"
  text={glyph(name)}
  fontSize={size}
  accessible={!!label}
  accessibilityLabel={label}
  accessibilityHidden={!label}
/>
