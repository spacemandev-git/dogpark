<!-- The bottom tab bar: five destinations, each a 48dp+ target with a label and an unread badge. -->
<script lang="ts">
  import { AccessibilityRole, AccessibilityState } from '@nativescript/core';
  import type { IconName } from './icons.ts';
  import { glyph } from './icons.ts';
  let {
    tabs,
    selected,
    onselect,
    ...rest
  }: { tabs: { id: string; label: string; icon: IconName; badge?: number }[]; selected: string; onselect: (id: string) => void; [key: string]: unknown } = $props();
</script>

<gridLayout rows="auto" {...rest} columns={tabs.map(() => '*').join(', ')} class="tabbar">
  {#each tabs as tab, i (tab.id)}
    <gridLayout
      col={i}
      rows="auto, auto"
      class="tab {tab.id === selected ? 'on' : ''}"
      accessible={true}
      accessibilityRole={AccessibilityRole.Button}
      accessibilityLabel={tab.badge ? `${tab.label}, ${tab.badge} new` : tab.label}
      accessibilityState={tab.id === selected ? AccessibilityState.Selected : undefined}
      ontap={() => onselect(tab.id)}
    >
      <label row={0} class="tab-pill" text={glyph(tab.icon)} horizontalAlignment="center" />
      {#if tab.badge}
        <label row={0} class="badge" text={tab.badge > 9 ? '9+' : String(tab.badge)} horizontalAlignment="center" verticalAlignment="top" marginLeft={30} />
      {/if}
      <label row={1} class="tab-label" text={tab.label} />
    </gridLayout>
  {/each}
</gridLayout>
