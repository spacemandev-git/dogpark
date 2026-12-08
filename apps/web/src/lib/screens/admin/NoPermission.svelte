<!-- Shown in place of an admin section the viewer's roles do not open. -->
<script lang="ts">
  import { POWER_INFO, type Power } from '@dogpark/shared';
  import EmptyState from '../../ui/EmptyState.svelte';

  let { power }: { power: Power } = $props();
</script>

<EmptyState icon="shield" title="You can't manage this" body="This needs the “{POWER_INFO[power].label}” power. Ask one of the group's admins if you think you should have it." />
