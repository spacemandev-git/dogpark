<!--
  Someone's profile in the community, by the handle (or DID) in the URL, or at the home of a group
  elsewhere they were found in (`?home=`). `?message` (the "Message"
  button on their member page) opens a chat with them as soon as it can.
-->
<script lang="ts">
  import { titled } from '#lib/social/community.svelte.ts';
  import { page } from '$app/state';
  import ProfileScreen from '#lib/social/screens/ProfileScreen.svelte';
  import type { PageProps } from './$types';
  import { remoteGroups } from '#lib/social/data/remote.svelte.ts';
  import { profileData } from './data.svelte.ts';

  let { params }: PageProps = $props();
  // A new seam per person, so moving from one profile to another starts from "loading".
  // `?home=` counts only for a place one of the person's own added groups lives.
  const asked = $derived(page.url.searchParams.get('home'));
  const home = $derived(asked && remoteGroups.groups.some((g) => g.home === asked) ? asked : null);
  const data = $derived(profileData(params.handle, home));
  const askedToMessage = $derived(page.url.searchParams.has('message'));
  let answered: typeof data | null = null;

  $effect(() => {
    if (!askedToMessage || answered === data || !data.readyToMessage) return;
    answered = data;
    data.startChatFromLink();
  });
  const title = $derived(data.profile ? `${data.profile.user.displayName || data.profile.user.handle} (@${data.profile.user.handle})` : 'Profile');
</script>

<svelte:head><title>{titled(`${title}`)}</title></svelte:head>
{#key data}
  <ProfileScreen {...data} />
{/key}
