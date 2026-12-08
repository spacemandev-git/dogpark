<!-- A thin flat progress bar (0 to 1). -->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  let { value, label = 'Progress', ...rest }: { value: number; label?: string; [key: string]: unknown } = $props();
  // Star sizes are read as whole numbers ("0.33*" is 0), so the split is in thousandths.
  const filled = $derived(Math.round(Math.min(1, Math.max(0, value)) * 1000));
</script>

<gridLayout {...rest} columns="{Math.max(1, filled)}*, {Math.max(1, 1000 - filled)}*" height={4} borderRadius={2} class="surface-alt" accessible={true} accessibilityRole={AccessibilityRole.ProgressBar} accessibilityLabel={label} accessibilityValue={`${Math.round(value * 100)}%`}>
  <stackLayout col={0} class="btn-primary" borderRadius={2} />
</gridLayout>
