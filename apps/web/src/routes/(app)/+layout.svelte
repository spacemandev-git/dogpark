<!--
  The signed-in app: everything inside renders in the shell (rail, tab bar, chats and channels
  sidebar). Until the session is known, and while the root layout moves someone who may not be here,
  it shows the splash instead.
-->
<script lang="ts">
  import { page } from '$app/state';
  import Splash from '#lib/components/Splash.svelte';
  import { session } from '#lib/data/session.svelte.ts';
  import AppShell from '#lib/shell/AppShell.svelte';
  import type { LayoutProps } from './$types';
  import { shellData } from './data.svelte.ts';

  let { children }: LayoutProps = $props();
  const data = shellData();
  const path = $derived(page.url.pathname);
  const hideSidebar = $derived(path.startsWith('/chats') || path.startsWith('/inbox') || /^\/g\/[^/]+\/channels\/[^/]+$/.test(path));
</script>

{#if session.me?.onboarded}
  <AppShell {...data} currentPath={path} {hideSidebar}>
    {@render children()}
  </AppShell>
{:else}
  <Splash />
{/if}
