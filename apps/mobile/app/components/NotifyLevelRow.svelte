<!--
  One kind of notification and how it reaches the person: alerts and the in-app list, the in-app
  list only, or not at all. The row itself is not `accessible`, so each choice stays reachable.
-->
<script lang="ts">
  import { NOTIFY_LEVELS, type NotifyLevel } from '@dogpark/shared';
  import Chip from '../ui/Chip.svelte';

  let { title, description = '', level, disabled = false, onchange, ...rest }: {
    title: string;
    description?: string;
    level: NotifyLevel;
    disabled?: boolean;
    onchange: (level: NotifyLevel) => void;
    [key: string]: unknown;
  } = $props();

  const LABEL: Record<NotifyLevel, string> = { push: 'Alerts and in-app', app: 'In-app only', off: 'Off' };
</script>

<stackLayout {...rest} padding="8 16">
  <label text={title} class="ink w-semibold" textWrap={true} accessibilityHidden={true} />
  {#if description}<label text={description} class="caption soft" textWrap={true} marginTop={2} accessibilityHidden={true} />{/if}
  <wrapLayout marginTop={6}>
    {#each NOTIFY_LEVELS as l (l)}
      <Chip text={LABEL[l]} on={level === l} a11y={`${title}: ${LABEL[l]}`} marginRight={8} marginBottom={6} ontap={() => !disabled && l !== level && onchange(l)} />
    {/each}
  </wrapLayout>
</stackLayout>
