<!-- A role's flair: its emoji and name on the role's pastel accent. -->
<script lang="ts">
  import type { RoleRow } from '@dogpark/stdb';
  import { flairColor } from '../lib/rows.ts';
  let { role, compact = false, ...rest }: { role: Pick<RoleRow, 'name' | 'color' | 'emoji'>; compact?: boolean; [key: string]: unknown } = $props();
  const color = $derived(flairColor(role) ?? 'slate');
  const text = $derived(compact && role.emoji ? role.emoji : `${role.emoji ? `${role.emoji} ` : ''}${role.name}`);
</script>

<label {...rest} class="flair accent-{color}" {text} verticalAlignment="middle" accessibilityLabel={`Role: ${role.name}`} />
