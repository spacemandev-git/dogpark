<!--
  The signed-in app: everything inside renders in the shell (rail, tab bar, chats and channels
  sidebar). Until the session is known, and while the root layout moves someone who may not be here,
  it shows the splash instead. Keeps the app icon's badge at what is unread, and this device's push
  registration current.
-->
<script lang="ts">
  import { page } from '$app/state';
  import Splash from '#lib/components/Splash.svelte';
  import { dp } from '#lib/data/client.ts';
  import { pwa } from '#lib/data/pwa.svelte.ts';
  import { session } from '#lib/data/session.svelte.ts';
  import { onDestroy } from 'svelte';
  import AppShell from '#lib/shell/AppShell.svelte';
  import type { LayoutProps } from './$types';
  import { shellData } from './data.svelte.ts';

  let { children }: LayoutProps = $props();
  const data = shellData();
  const path = $derived(page.url.pathname);
  const unreadChats = $derived(data.chats.reduce((n, c) => n + (c.muted ? 0 : c.unread), 0));

  $effect(() => pwa.setBadge(session.me?.onboarded ? data.unreadNotifications + unreadChats : 0));
  onDestroy(() => pwa.setBadge(0));

  // Browsers replace a push subscription now and then; tell the server about the new one. Only
  // where permission is already given, so this never asks.
  let pushChecked = false;
  $effect(() => {
    if (pushChecked || !session.me?.onboarded) return;
    pushChecked = true;
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') void dp.push.refresh().catch(() => {});
  });
  const hideSidebar = $derived(path.startsWith('/chats') || path.startsWith('/inbox') || /^\/g\/[^/]+\/channels\/[^/]+$/.test(path));
</script>

{#if session.me?.onboarded}
  <AppShell {...data} currentPath={path} {hideSidebar}>
    {@render children()}
  </AppShell>
{:else}
  <Splash />
{/if}
