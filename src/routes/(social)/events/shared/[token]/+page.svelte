<!-- The landing page behind an event's share link, for people outside the group. -->
<script lang="ts">
  import type { PageProps } from './$types';
  import SharedEventPage from './SharedEventPage.svelte';

  let { params }: PageProps = $props();
</script>

{#key params.token}
  <SharedEventPage token={params.token} />
{/key}
