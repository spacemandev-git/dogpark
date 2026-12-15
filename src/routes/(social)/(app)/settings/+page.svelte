<!-- Settings: profile, location, notifications, encrypted chat, appearance, sign out. -->
<script lang="ts">
  import SettingsScreen from '#lib/social/screens/SettingsScreen.svelte';
  import { theme } from '#lib/social/theme/preference.svelte.ts';
  import { settingsData } from './data.svelte.ts';

  const data = settingsData();
</script>

<svelte:head><title>Settings · Dog Park</title></svelte:head>
<SettingsScreen {...data} theme={theme.choice} />
