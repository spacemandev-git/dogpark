<!-- Someone's public profile, by the handle (or DID) in the URL. -->
<script lang="ts">
  import ProfileScreen from '#lib/screens/ProfileScreen.svelte';
  import type { PageProps } from './$types';
  import { profileData } from './data.svelte.ts';

  let { params }: PageProps = $props();
  // A new seam per person, so moving from one profile to another starts from "loading".
  const data = $derived(profileData(params.handle));
  const title = $derived(data.profile ? `${data.profile.user.displayName || data.profile.user.handle} (@${data.profile.user.handle})` : 'Profile');
</script>

<svelte:head><title>{title} · Dog Park</title></svelte:head>
{#key data}
  <ProfileScreen {...data} />
{/key}
