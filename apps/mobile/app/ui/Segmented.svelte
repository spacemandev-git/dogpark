<!-- In-screen tabs (a group's Posts / Events / Channels / ...). Scrolls sideways when they do not fit. -->
<script lang="ts">
  import { AccessibilityRole, AccessibilityState } from '@nativescript/core';
  let { items, selected = $bindable(0), onselect, ...rest }: { items: string[]; selected?: number; onselect?: (i: number) => void; [key: string]: unknown } = $props();
</script>

<scrollView {...rest} orientation="horizontal" scrollBarIndicatorVisible={false}>
  <stackLayout orientation="horizontal" class="seg">
    {#each items as item, i (item)}
      <label
        text={item}
        class="seg-item {i === selected ? 'on' : ''}"
        verticalAlignment="middle"
        minWidth={64}
        accessible={true}
        accessibilityRole={AccessibilityRole.Button}
        accessibilityLabel={item}
        accessibilityState={i === selected ? AccessibilityState.Selected : undefined}
        ontap={() => {
          selected = i;
          onselect?.(i);
        }}
      />
    {/each}
  </stackLayout>
</scrollView>
