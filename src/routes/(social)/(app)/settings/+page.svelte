<!-- Settings: profile, location, notifications, encrypted chat, appearance, sign out, and who provides the service. -->
<script lang="ts">
  import { page } from '$app/state';
  import type { Operator } from '#lib/platform/operator.ts';
  import { currentCommunity, titled } from '#lib/social/community.svelte.ts';
  import SettingsScreen from '#lib/social/screens/SettingsScreen.svelte';
  import { theme } from '#lib/social/theme/preference.svelte.ts';
  import { settingsData } from './data.svelte.ts';

  const data = settingsData();
  // The root layout's operator is null on a self-hosted server: that install's terms are not ours.
  const about = $derived.by(() => {
    const operator = page.data.operator as Operator | null | undefined;
    const origin = currentCommunity()?.platformOrigin ?? '';
    return operator
      ? { operatorName: operator.name, operatorUrl: operator.url, termsUrl: `${origin}/terms`, privacyUrl: `${origin}/privacy`, support: operator.support }
      : null;
  });
</script>

<svelte:head><title>{titled('Settings')}</title></svelte:head>
<SettingsScreen {...data} theme={theme.choice} {about} ownDomain={Boolean(currentCommunity()?.elsewhere)} />
