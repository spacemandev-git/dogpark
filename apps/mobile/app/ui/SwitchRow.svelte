<!-- A toggle with a label and optional description. The whole row is the touch target. -->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  let {
    label,
    description = '',
    checked = $bindable(false),
    disabled = false,
    onchange,
    ...rest
  }: { label: string; description?: string; checked?: boolean; disabled?: boolean; onchange?: (v: boolean) => void; [key: string]: unknown } = $props();

  function set(v: boolean) {
    if (v === checked) return;
    checked = v;
    onchange?.(v);
  }
</script>

<gridLayout columns="*, auto" minHeight={56} paddingTop={8} paddingBottom={8} {...rest} ontap={() => !disabled && set(!checked)}>
  <stackLayout col={0} verticalAlignment="middle" accessibilityHidden={true}>
    <label text={label} class="ink w-semibold" textWrap={true} />
    {#if description}<label text={description} class="caption soft" textWrap={true} marginTop={2} />{/if}
  </stackLayout>
  <switch
    col={1}
    checked={checked}
    isEnabled={!disabled}
    verticalAlignment="middle"
    marginLeft={12}
    accessibilityLabel={label}
    accessibilityHint={description}
    accessibilityRole={AccessibilityRole.Switch}
    oncheckedChange={(e: { value: boolean }) => set(e.value)}
  />
</gridLayout>
