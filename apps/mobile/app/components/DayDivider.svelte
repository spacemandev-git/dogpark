<!-- "Today", "Yesterday" or a date between messages; or the red "New" line at the first unread. -->
<script lang="ts">
  import { AccessibilityRole } from '@nativescript/core';
  let { label, unread = false }: { label: string; unread?: boolean } = $props();
</script>

<gridLayout rows="auto" columns="*, auto, *" marginTop={16} marginBottom={4} paddingLeft={12} paddingRight={12} accessible={true} accessibilityLabel={unread ? 'New messages below' : label} accessibilityRole={AccessibilityRole.Header}>
  <stackLayout col={0} height={1} class={unread ? 'unread-line' : 'divider'} verticalAlignment="middle" />
  <label col={1} text={label} class="caption w-bold {unread ? 'danger' : 'faint'}" marginLeft={10} marginRight={10} />
  <stackLayout col={2} height={1} class={unread ? 'unread-line' : 'divider'} verticalAlignment="middle" />
</gridLayout>
