<!-- Home: the member's feed across their groups, at /home (the site's own front page is /). -->
<script lang="ts">
  import HomeScreen from '#lib/social/screens/HomeScreen.svelte';
  import { homeData } from './data.svelte.ts';

  const data = homeData();
</script>

<svelte:head><title>Home · Dog Park</title></svelte:head>
<HomeScreen {...data} />
