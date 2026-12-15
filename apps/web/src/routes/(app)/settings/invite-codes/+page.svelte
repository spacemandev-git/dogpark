<!-- Settings → Invite codes, for Dog Park's site admins: the codes sign-up on its PDS requires. -->
<script lang="ts">
  import SiteInvitesScreen from '#lib/screens/SiteInvitesScreen.svelte';
  import { inviteCodesData } from './data.svelte.ts';

  const data = inviteCodesData();
</script>

<svelte:head><title>Invite codes · Dog Park</title></svelte:head>
<SiteInvitesScreen {...data} />
