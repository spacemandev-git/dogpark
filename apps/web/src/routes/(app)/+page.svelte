<!-- Home. -->
<script lang="ts">
  import HomeScreen from '#lib/screens/HomeScreen.svelte';
  import { homeData } from './data-home.svelte.ts';

  const data = homeData();
</script>

<svelte:head><title>Home · Dog Park</title></svelte:head>
<HomeScreen {...data} />
