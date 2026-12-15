<!-- /dev/gallery/<entry>?state=<state>: one screen in one state. -->
<script lang="ts">
  import type { PageProps } from './$types';

  let { data }: PageProps = $props();
</script>

<data.EntryView id={data.id} />
