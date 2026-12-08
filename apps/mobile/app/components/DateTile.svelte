<!-- The month and day block on event cards, in the event's time zone. -->
<script lang="ts">
  import { dateTile } from '../lib/format.ts';
  let { at, timeZone, cancelled = false, ...rest }: { at: number; timeZone: string; cancelled?: boolean; [key: string]: unknown } = $props();
  const d = $derived(dateTile(at, timeZone));
</script>

<stackLayout {...rest} width={56} height={60} borderRadius={14} class={cancelled ? 'surface-alt' : 'tint'} verticalAlignment="top" accessibilityHidden={true}>
  <label text={d.month} class="overline center" marginTop={8} />
  <label text={d.day} class="h2 center" />
</stackLayout>
